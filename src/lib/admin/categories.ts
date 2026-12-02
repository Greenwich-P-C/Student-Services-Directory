import type pg from "pg";
import { withTransaction, type Queryable } from "@/lib/db/pool";
import { AppError, pgCode } from "@/lib/errors";

export interface Category {
  id: number;
  name: string;
}

export interface CategoryWithUsage extends Category {
  listingCount: number;
}

/** Categories businesses can choose from. Archived ones are left out. */
export async function listCategories(db: Queryable): Promise<Category[]> {
  const { rows } = await db.query<Category>(
    "SELECT id, name FROM categories WHERE archived_at IS NULL ORDER BY lower(name), id",
  );
  return rows;
}

/** Active categories with the count of non-deleted listings whose live or pending revision uses each. */
export async function listCategoriesWithUsage(db: Queryable): Promise<CategoryWithUsage[]> {
  const { rows } = await db.query<CategoryWithUsage>(
    `SELECT c.id,
            c.name,
            COALESCE((
              SELECT count(DISTINCT r.listing_id)::int
                FROM listing_revisions r
                JOIN listings l ON l.id = r.listing_id
               WHERE r.category_id = c.id
                 AND l.deleted_at IS NULL
                 AND (r.status = 'pending' OR r.id = l.live_revision_id)
            ), 0) AS "listingCount"
       FROM categories c
      WHERE c.archived_at IS NULL
      ORDER BY lower(c.name), c.id`,
  );
  return rows;
}

function cleanName(name: unknown): string {
  const value = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!value || value.length > 80) throw new AppError("bad_request", "Category names are 1 to 80 characters.");
  return value;
}

export async function createCategory(db: Queryable, name: unknown): Promise<Category> {
  try {
    const { rows } = await db.query<Category>("INSERT INTO categories (name) VALUES ($1) RETURNING id, name", [
      cleanName(name),
    ]);
    return rows[0]!;
  } catch (error) {
    if (pgCode(error) === "23505") throw new AppError("conflict", "That category already exists.");
    throw error;
  }
}

export async function renameCategory(db: Queryable, id: number, name: unknown): Promise<Category> {
  try {
    const { rows } = await db.query<Category>(
      "UPDATE categories SET name = $2 WHERE id = $1 AND archived_at IS NULL RETURNING id, name",
      [id, cleanName(name)],
    );
    if (!rows[0]) throw new AppError("not_found", "Category not found.");
    return rows[0];
  } catch (error) {
    if (pgCode(error) === "23505") throw new AppError("conflict", "That category already exists.");
    throw error;
  }
}

/**
 * Remove a category. Refused while a live or pending revision uses it. If only
 * old revisions still reference it, it is archived instead of deleted.
 * Revisions lock the category row (FOR SHARE) when they're written, so this
 * can't race a new submission.
 */
export async function deleteCategory(db: pg.Pool, id: number): Promise<{ archived: boolean }> {
  return withTransaction(db, async (client) => {
    const { rows } = await client.query(
      "SELECT 1 FROM categories WHERE id = $1 AND archived_at IS NULL FOR UPDATE",
      [id],
    );
    if (rows.length === 0) throw new AppError("not_found", "Category not found.");
    const { rows: usage } = await client.query<{ current: boolean; historical: boolean }>(
      `SELECT EXISTS (
                SELECT 1 FROM listing_revisions r
                  JOIN listings l ON l.id = r.listing_id
                 WHERE r.category_id = $1
                   AND l.deleted_at IS NULL
                   AND (r.status = 'pending' OR r.id = l.live_revision_id)
              ) AS current,
              EXISTS (SELECT 1 FROM listing_revisions WHERE category_id = $1) AS historical`,
      [id],
    );
    if (usage[0]!.current) {
      throw new AppError("conflict", "Listings still use this category. Move them first.");
    }
    if (usage[0]!.historical) {
      await client.query("UPDATE categories SET archived_at = now() WHERE id = $1", [id]);
      return { archived: true };
    }
    await client.query("DELETE FROM categories WHERE id = $1", [id]);
    return { archived: false };
  });
}
