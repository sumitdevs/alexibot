
export interface Word {
  word_id: number;
  lemma: string;
  lang: string;
  forms: WordForm[];
}

export interface WordForm {
  form: string;
  tags?: string[];
  status?: string;
}

export interface Etymology {
  etymology_id: number;
  word_id: number;
  text: string | null;
  origin_terms: Array<{ term: string; link: string }>;
  links: Array<[string, string]>;
}

export interface Synset {
  synset_id: number;
  pos: 'n' | 'v' | 'a' | 'r' | 's';
  gloss: string;
  synonyms: string[];
  embedding?: number[];
}

export interface Sense {
  sense_id: number;
  word_id: number;
  synset_id: number;
  sense_number: number | null;
  example: Example[] | null;
}

export interface Example {
  text: string;
  type?: string;
  ref?: string;
  bold_text_offsets?: Array<[number, number]>;
}

export interface Pronunciation {
  pronunciation_id: number;
  word_id: number;
  ipa: string | null;
  audio_url: string | null;
}

export interface WordDetails {
  word: Word;
  etymology: Etymology | null;
  synsets: Array<{
    synset: Synset;
    sense_number: number | null;
    example: Example[] | null;
  }>;
  pronunciations: Pronunciation[];
}

export interface CreateWordRequest {
  lemma: string;
  lang?: string;
  forms?: WordForm[];
  etymology?: {
    text?: string | null;
    origin_terms?: Array<{ term: string; link: string }>;
    links?: Array<[string, string]>;
  };
  synsets: Array<{
    pos: 'n' | 'v' | 'a' | 'r' | 's';
    gloss: string;
    synonyms: string[];
    sense_number?: number;
    example?: Example[] | null;
  }>;
  pronunciations?: Array<{
    ipa?: string;
    audio_url?: string;
  }>;
}
