/**
 * Work budgets for actions that touch many papers at once.
 *
 * These are not timings. Each one bounds how much work or how many state
 * updates one bulk action may cause, and each used to be a literal sitting
 * inside the loop it controlled. Naming them makes the three call sites
 * comparable and lets a test prove that extracting them moved no number.
 */

/** Presigned download URLs are refused rather than queued when the concurrency is high. */
export const DOWNLOAD_LANES = 3

/** A download nobody asked for, started by the quiet launch sync, goes one
 *  file at a time: opening the app must not take bandwidth the reader is
 *  using for something else. The reader can still stop it from the bar. */
export const STARTUP_DOWNLOAD_LANES = 1

/** Local paths are accumulated and written back in batches, then flushed at the end. */
export const DOWNLOAD_FLUSH_EVERY = 10

/** A batch reports progress in at most this many steps, not once per document. */
export const BATCH_PROGRESS_STEPS = 20

/** A bulk edit sends one cloud call per paper. One lane made a hundred-paper
 *  batch a hundred round trips end to end; an unbounded Promise.all would
 *  race the rate limit. This matches the other bounded cloud pools. */
export const BATCH_LANES = 3

/** Confirmed import entries are created on this many lanes. One at a time
 *  made a large BibTeX file a queue of round trips; firing all of them at
 *  once would race the cloud's rate limit and scramble the created order. */
export const IMPORT_LANES = 3
