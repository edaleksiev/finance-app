const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastTime = -1;
let lastRand: number[] = [];

function randomDigits(): number[] {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x & 31);
}

/** 26-char ULID; strictly increasing within the same millisecond. */
export function newId(): string {
  let now = Date.now();
  if (now <= lastTime) {
    // same ms (or clock went back): increment the random part
    now = lastTime;
    let i = lastRand.length - 1;
    while (i >= 0 && lastRand[i] === 31) lastRand[i--] = 0;
    if (i >= 0) lastRand[i]++;
    else {
      // overflow (practically impossible): move to next ms
      now = lastTime + 1;
      lastRand = randomDigits();
    }
  } else {
    lastRand = randomDigits();
  }
  lastTime = now;
  let t = '';
  let n = now;
  for (let i = 0; i < 10; i++) {
    t = ALPHABET[n % 32] + t;
    n = Math.floor(n / 32);
  }
  return t + lastRand.map((d) => ALPHABET[d]).join('');
}
