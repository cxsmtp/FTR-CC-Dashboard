
/**
 * Limit how many async tasks run at once; the rest wait their turn. Tasks
 * marked low priority (background refreshes) only get a slot when no
 * interactive task is waiting, so a backlog of refreshes never delays a
 * reader's request.
 */
export class Semaphore {
  #high = [];
  #low = [];
  #active = 0;

  constructor(limit) {
    this.limit = limit;
  }

  get active() {
    return this.#active;
  }

  get waiting() {
    return this.#high.length + this.#low.length;
  }

  get waitingLow() {
    return this.#low.length;
  }

  /**
   * A new limit, at once: raised, calls waiting go now; lowered, calls already running finish and the next waits
   * until fewer than the new limit run.
   */
  setLimit(limit) {
    const next = Math.max(1, Number(limit) || 1);
    if (next === this.limit) return;
    this.limit = next;
    while (this.#active < this.limit) {
      const go = this.#high.shift() ?? this.#low.shift();
      if (!go) break;
      this.#active += 1;
      go();
    }
  }

  async run(task, { low = false } = {}) {
    // A finished task hands its slot straight to the next in line, so a new
    // caller can never slip in between and exceed the limit.
    if (this.#active >= this.limit) await new Promise((resolve) => (low ? this.#low : this.#high).push(resolve));
    else this.#active += 1;
    try {
      return await task();
    } finally {
      // Over the limit (it was lowered meanwhile): the slot is given up, not handed on.
      const next = this.#active > this.limit ? null : this.#high.shift() ?? this.#low.shift();
      if (next) next();
      else this.#active -= 1;
    }
  }
}
