import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Embedder } from "../services/embedder";
import { db } from "../config/db.config";

type PartOfSpeech = "n" | "v" | "a" | "r" | "s";

interface ExampleRecord {
  text: string;
  type?: string;
  ref?: string;
  bold_text_offsets?: unknown;
}

interface SenseRecord {
  id?: string;
  glosses?: string[];
  raw_glosses?: string[];
  tags?: string[];
  topics?: string[];
  examples?: ExampleRecord[];
  synonyms?: Array<{ word?: string }>;
}

interface EntryRecord {
  word?: string;
  lang?: string;
  lang_code?: string;
  pos?: string;
  forms?: Array<{ form?: string; tags?: string[]; raw_tags?: string[] }>;
  etymology_text?: string;
  etymology_links?: Array<[string, string]>;
  sounds?: Array<{ ipa?: string; audio?: string; ogg_url?: string; mp3_url?: string }>;
  senses?: SenseRecord[];
}

interface PreparedSense {
  synsetId: string;
  pos: PartOfSpeech;
  gloss: string;
  synonyms: string[];
  example: ExampleRecord[] | null;
  senseNumber: number;
  embedding: number[] | null;
}

const DATA_FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/data.jsonl");
const START_LINE = process.argv[3] === undefined ? 1 : Number(process.argv[3]);
const POS_MAP: Record<string, PartOfSpeech> = {
  noun: "n",
  verb: "v",
  adjective: "a",
  "adjective satellite": "s",
  adverb: "r",
};
const BATCH_LOG_INTERVAL = 1_000;

async function* readJsonlLines(filePath: string): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let pending = "";

  for await (const chunk of createReadStream(filePath)) {
    pending += decoder.write(chunk);
    let start = 0;
    let newlineIndex: number;
    while ((newlineIndex = pending.indexOf("\n", start)) !== -1) {
      let line = pending.slice(start, newlineIndex);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      yield line;
      start = newlineIndex + 1;
    }
    if (start > 0) pending = pending.slice(start);
  }

  pending += decoder.end();
  if (pending.length > 0) yield pending;
}

function stableSynsetId(entry: EntryRecord, sense: SenseRecord, index: number): string {
  const stableKey = sense.id ?? `${entry.lang_code}:${entry.word}:${entry.pos}:${index}:${sense.glosses?.[0] ?? ""}`;
  // Keep the digest positive and within PostgreSQL BIGINT's signed range.
  const value = BigInt(`0x${createHash("sha256").update(stableKey).digest("hex").slice(0, 16)}`)
    & 0x7fff_ffff_ffff_ffffn;
  return value.toString();
}

function normalizeExamples(examples: ExampleRecord[] | undefined): ExampleRecord[] | null {
  if (!examples?.length) return null;
  return examples.filter((example) => typeof example.text === "string" && example.text.trim().length > 0);
}

async function prepareSenses(entry: EntryRecord, pos: PartOfSpeech, embedder: Embedder): Promise<PreparedSense[]> {
  const prepared: PreparedSense[] = [];
  for (const [index, sense] of (entry.senses ?? []).entries()) {
    const gloss = (sense.glosses?.[0] ?? sense.raw_glosses?.[0] ?? "").trim();
    const example = normalizeExamples(sense.examples);
    const embeddingText = [gloss, ...(example ?? []).map((item) => item.text)].filter(Boolean).join("\n");
    let embedding: number[] | null = null;
    if (embeddingText) {
      try {
        embedding = await embedder.embed(embeddingText);
      } catch (error) {
        console.warn(`Embedding failed for ${entry.word} sense ${index + 1}; storing NULL.`, error);
      }
    }

    prepared.push({
      synsetId: stableSynsetId(entry, sense, index),
      pos,
      gloss: gloss || entry.word || "",
      synonyms: (sense.synonyms ?? []).map(({ word }) => word).filter((word): word is string => Boolean(word)),
      example,
      senseNumber: index + 1,
      embedding,
    });
  }
  return prepared;
}

async function importEntry(entry: EntryRecord, embedder: Embedder): Promise<boolean> {
  if (entry.lang_code !== "en" || !entry.word?.trim()) return false;
  const pos = POS_MAP[entry.pos ?? ""];
  if (!pos) return false;

  const lemma = entry.word.trim();
  const forms = (entry.forms ?? [])
    .filter((form) => typeof form.form === "string" && form.form.length > 0)
    .map((form) => ({
      form: form.form,
      tags: [...(form.tags ?? []), ...(form.raw_tags ?? [])],
    }));
  const senses = await prepareSenses(entry, pos, embedder);

  await db.begin(async (tx) => {
    const [word] = await tx`
      INSERT INTO words (lemma, lang, forms)
      VALUES (${lemma}, ${entry.lang || "English"}, ${tx.json(forms)})
      ON CONFLICT (lemma) DO UPDATE
      SET lang = EXCLUDED.lang,
          forms = CASE WHEN jsonb_array_length(EXCLUDED.forms) > 0 THEN EXCLUDED.forms ELSE words.forms END
      RETURNING word_id
    `;
    if (!word) throw new Error(`Could not create word '${lemma}'`);

    for (const sense of senses) {
      const embedding = sense.embedding ? JSON.stringify(sense.embedding) : null;
      await tx`
        INSERT INTO synsets (synset_id, pos, gloss, synonyms, embedding)
        VALUES (
          ${sense.synsetId}, ${sense.pos}, ${sense.gloss},
          ${tx.json(sense.synonyms)}, ${embedding}::vector
        )
        ON CONFLICT (synset_id) DO UPDATE
        SET pos = EXCLUDED.pos,
            gloss = EXCLUDED.gloss,
            synonyms = EXCLUDED.synonyms,
            embedding = COALESCE(EXCLUDED.embedding, synsets.embedding)
      `;

      await tx`
        INSERT INTO senses (word_id, synset_id, sense_number, example)
        VALUES (${word.word_id}, ${sense.synsetId}, ${sense.senseNumber}, ${sense.example ? tx.json(sense.example) : null})
        ON CONFLICT (word_id, synset_id) DO UPDATE
        SET sense_number = EXCLUDED.sense_number,
            example = EXCLUDED.example
      `;
    }

    if (entry.etymology_text || entry.etymology_links?.length) {
      const originTerms = (entry.etymology_links ?? []).map(([term, link]) => ({ term, link }));
      await tx`
        INSERT INTO etymology (word_id, text, origin_terms, links)
        VALUES (
          ${word.word_id}, ${entry.etymology_text ?? null},
          ${tx.json(originTerms)}, ${tx.json(entry.etymology_links ?? [])}
        )
        ON CONFLICT (word_id) DO UPDATE
        SET text = COALESCE(EXCLUDED.text, etymology.text),
            links = CASE WHEN jsonb_array_length(EXCLUDED.links) > 0 THEN EXCLUDED.links ELSE etymology.links END
      `;
    }

    for (const sound of entry.sounds ?? []) {
      if (!sound.ipa && !sound.ogg_url && !sound.mp3_url && !sound.audio) continue;
      const audioUrl = sound.ogg_url ?? sound.mp3_url ?? sound.audio ?? null;
      await tx`
        INSERT INTO pronunciations (word_id, ipa, audio_url)
        SELECT ${word.word_id}, ${sound.ipa ?? null}, ${audioUrl}
        WHERE NOT EXISTS (
          SELECT 1 FROM pronunciations
          WHERE word_id = ${word.word_id}
            AND ipa IS NOT DISTINCT FROM ${sound.ipa ?? null}
            AND audio_url IS NOT DISTINCT FROM ${audioUrl}
        )
      `;
    }
  });
  return true;
}

async function main(): Promise<void> {
  if (!Number.isSafeInteger(START_LINE) || START_LINE < 1) {
    throw new Error(`Start line must be a positive integer; received '${process.argv[3]}'.`);
  }

  const embedder = Embedder.getInstance();
  let lines = 0;
  let imported = 0;
  let skipped = 0;
  try {
    for await (const line of readJsonlLines(DATA_FILE)) {
      lines += 1;
      if (lines < START_LINE) continue;
      if (!line.trim()) continue;
      try {
        const normalizedLine = line.replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
        const entry = JSON.parse(normalizedLine) as EntryRecord;
        if (await importEntry(entry, embedder)) imported += 1;
        else skipped += 1;
      } catch (error) {
        console.error(`Failed on JSONL line ${lines}; stopping so the bad record is not silently skipped.`, error);
        throw error;
      }

      if (lines % BATCH_LOG_INTERVAL === 0) {
        console.log(`Processed ${lines.toLocaleString()} lines; imported ${imported.toLocaleString()} English entries, skipped ${skipped.toLocaleString()}.`);
      }
    }

    console.log(`Finished. Processed ${lines.toLocaleString()} lines; imported ${imported.toLocaleString()} English entries, skipped ${skipped.toLocaleString()}.`);
  } finally {
    await db.end();
  }
}

main().catch((error) => {
  console.error("Seed2 failed:", error);
  process.exitCode = 1;
});
