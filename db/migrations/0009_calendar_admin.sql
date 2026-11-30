CREATE TABLE calendar_pc_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 180),
  start_time time,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Hide individual published occurrences, including when the fallback feed is used.
CREATE TABLE calendar_hidden_pc_events (
  day date NOT NULL,
  title_key text NOT NULL,
  PRIMARY KEY (day, title_key)
);

CREATE TABLE calendar_pupil_free_overrides (
  day date PRIMARY KEY,
  is_pupil_free boolean NOT NULL
);

CREATE TABLE calendar_term_dates (
  year smallint NOT NULL,
  term smallint NOT NULL CHECK (term BETWEEN 1 AND 4),
  staff_start date NOT NULL,
  student_start date,
  student_end date NOT NULL,
  PRIMARY KEY (year, term),
  -- The Term 1 student start is held in school_years for listing rollover.
  CHECK ((term = 1) = (student_start IS NULL)),
  CHECK (staff_start <= COALESCE(student_start, student_end) AND COALESCE(student_start, staff_start) <= student_end),
  CHECK (extract(year FROM staff_start) = year AND extract(year FROM COALESCE(student_start, staff_start)) = year
    AND extract(year FROM student_end) = year)
);
