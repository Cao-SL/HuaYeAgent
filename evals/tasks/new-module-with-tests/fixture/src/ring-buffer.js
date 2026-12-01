/**
 * Fixed-size FIFO buffer; pushing onto a full buffer drops the oldest item.
 */
export class RingBuffer {
  #items;
  #start = 0;
  #length = 0;

  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(`capacity must be a positive integer, got ${capacity}`);
    }
    this.#items = new Array(capacity);
  }

  get size() {
    return this.#length;
  }

  push(item) {
    const cap = this.#items.length;
    this.#items[(this.#start + this.#length) % cap] = item;
    if (this.#length < cap) this.#length++;
    else this.#start = (this.#start + 1) % cap;
    return this;
  }

  toArray() {
    const cap = this.#items.length;
    return Array.from({ length: this.#length }, (_, i) => this.#items[(this.#start + i) % cap]);
  }
}
