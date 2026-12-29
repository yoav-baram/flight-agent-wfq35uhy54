import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const BASE_BACKOFF_MS = 30 * 60 * 1000;
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;

/*
 * Circuit breaker: after a real block, send NO requests for a
 * while - 30 minutes, doubling on each consecutive block up to 6
 * hours - rather than keep probing. Continuing to hammer a service
 * that is refusing you only prolongs the block.
 *
 * In memory by default. persistTo() also keeps it in a file, for
 * hosts where every check is a brand new process (the GitHub runner)
 * and an in-memory backoff would be forgotten immediately.
 */
export class RateLimitBreaker {
  private blockedUntil = 0;
  private consecutiveBlocks = 0;
  private filePath: string | undefined;

  persistTo(filePath: string): void {
    this.filePath = filePath;

    if (!existsSync(filePath)) {
      return;
    }

    try {
      const saved = JSON.parse(readFileSync(filePath, "utf-8"));

      if (
        Number.isFinite(saved?.blockedUntil) &&
        Number.isInteger(saved?.consecutiveBlocks)
      ) {
        this.blockedUntil = saved.blockedUntil;
        this.consecutiveBlocks = saved.consecutiveBlocks;
      }
    } catch (error) {
      console.error(
        `[rate-limit] Ignoring unreadable ${filePath}: ` +
          `${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /* When requests may resume (epoch ms), or undefined if they may now. */
  openUntil(now: number = Date.now()): number | undefined {
    return now < this.blockedUntil ? this.blockedUntil : undefined;
  }

  /* Records a block and returns when requests may resume. */
  trip(now: number = Date.now()): number {
    this.consecutiveBlocks++;

    this.blockedUntil =
      now +
      Math.min(
        BASE_BACKOFF_MS * 2 ** (this.consecutiveBlocks - 1),
        MAX_BACKOFF_MS
      );

    this.save();

    return this.blockedUntil;
  }

  /* Google answered with real flights: the next block starts over at 30 min. */
  reset(): void {
    if (this.consecutiveBlocks === 0) {
      return;
    }

    this.consecutiveBlocks = 0;
    this.blockedUntil = 0;
    this.save();
  }

  private save(): void {
    if (!this.filePath) {
      return;
    }

    mkdirSync(dirname(this.filePath), { recursive: true });

    const tmpPath = `${this.filePath}.${process.pid}.tmp`;

    writeFileSync(
      tmpPath,
      JSON.stringify(
        {
          blockedUntil: this.blockedUntil,
          consecutiveBlocks: this.consecutiveBlocks,
        },
        null,
        2
      )
    );

    renameSync(tmpPath, this.filePath);
  }
}
