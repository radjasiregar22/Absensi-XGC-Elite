-- Kelompok kelas klub. Sesi tanpa kelas = untuk semua kelas. Anggota/coach boleh di lebih dari satu kelas.
CREATE TABLE class_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort INTEGER NOT NULL
);
INSERT INTO class_groups (id, name, sort) VALUES
  (1, 'Kelas Akademi', 1), (2, 'KU8', 2), (3, 'KU9', 3), (4, 'KU10', 4), (5, 'KU11', 5), (6, 'KU12', 6),
  (7, 'KU13', 7), (8, 'KU14', 8), (9, 'KU15', 9), (10, 'KU16', 10), (11, 'KU17', 11), (12, 'KU18', 12),
  (13, 'KU19-23', 13);
CREATE TABLE user_groups (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES class_groups(id),
  PRIMARY KEY (user_id, group_id)
);
CREATE TABLE training_groups (
  training_id INTEGER NOT NULL REFERENCES trainings(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES class_groups(id),
  PRIMARY KEY (training_id, group_id)
);
