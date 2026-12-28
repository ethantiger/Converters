export type Quality = 'small' | 'balanced' | 'high';

export interface Options {
  quality: Quality;
  /** Longest allowed video height in pixels, or 0 to keep the original. */
  maxHeight: number;
  stripMetadata: boolean;
}

export interface Context {
  options: Options;
  signal: AbortSignal;
  /** fraction is 0..1, or null while the amount of work is unknown. */
  progress(fraction: number | null, stage: string): void;
}

export interface Output { blob: Blob; ext: string; note?: string }
