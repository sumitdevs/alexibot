import { db } from "../config/db.config";



// words table

await db`
CREATE TABLE IF NOT EXISTS words (
  word_id SERIAL PRIMARY KEY,
  lemma VARCHAR(255) NOT NULL UNIQUE,
  lang VARCHAR(100) NOT NULL DEFAULT 'English',
  forms JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(forms) = 'array')
);
`;

// Keep existing installations in sync with the current schema.
// await db`
// ALTER TABLE words
//   ADD COLUMN IF NOT EXISTS lang VARCHAR(100) NOT NULL DEFAULT 'English',
//   ADD COLUMN IF NOT EXISTS forms JSONB NOT NULL DEFAULT '[]'::jsonb;
// `;

// synsets table
await db`
CREATE TABLE IF NOT EXISTS synsets (
  synset_id BIGINT PRIMARY KEY,
  pos CHAR(1) NOT NULL CHECK (pos IN ('n','v','a','r','s')),
  gloss TEXT NOT NULL,
  synonyms JSONB NOT NULL DEFAULT '[]'::jsonb,
  embedding vector(384)  
);
`;

// senses link table
await db` 
CREATE TABLE IF NOT EXISTS senses (
  sense_id SERIAL PRIMARY KEY,
  word_id INTEGER NOT NULL REFERENCES words(word_id) ON DELETE CASCADE,
  synset_id BIGINT NOT NULL REFERENCES synsets(synset_id) ON DELETE CASCADE,
  sense_number INTEGER,
  example JSONB DEFAULT NULL CHECK (example IS NULL OR jsonb_typeof(example) = 'array'),
  UNIQUE(word_id, synset_id)
);
`;

await db`
ALTER TABLE senses
  ADD COLUMN IF NOT EXISTS example JSONB DEFAULT NULL;
`;

// Etymology is word-level data; origin_terms retains the structured source terms.
await db`
CREATE TABLE IF NOT EXISTS etymology (
  etymology_id BIGSERIAL PRIMARY KEY,
  word_id INTEGER NOT NULL UNIQUE REFERENCES words(word_id) ON DELETE CASCADE,
  text TEXT,
  origin_terms JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(origin_terms) = 'array'),
  links JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(links) = 'array')
);
`;

// pronunciations table
await db`
CREATE TABLE IF NOT EXISTS pronunciations (
  pronunciation_id SERIAL PRIMARY KEY,
  word_id INTEGER NOT NULL REFERENCES words(word_id) ON DELETE CASCADE,
  ipa TEXT,
  audio_url TEXT
);
`;

await db`
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);
`;

await db `
CREATE TABLE IF NOT EXISTS word_bank (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id INTEGER NOT NULL REFERENCES WORDS(word_id) ON DELETE CASCADE,
  synset_id BIGINT NOT NULL REFERENCES synsets(synset_id) ON DELETE CASCADE,
  created_at TIMESTAMP DEFAULT NOW()
);
`;

await db `
CREATE TABLE IF NOT EXISTS user_history (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id INTEGER NOT NULL REFERENCES WORDS(word_id) ON DELETE CASCADE,
  context TEXT,
  synset_id BIGINT NOT NULL REFERENCES synsets(synset_id) ON DELETE CASCADE,
  similarity REAL NOT NULL CHECK (similarity BETWEEN 0.0 AND 1.0),
  created_at TIMESTAMP DEFAULT NOW()
);
`;

await db.end();
