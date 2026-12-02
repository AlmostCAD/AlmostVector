// L0 · Lengths, coordinates and angles as the user reads and types them. The document is always inches / radians; this
// module is the only place that knows about fractions, millimeters, points, degrees and the two coordinate styles.
//
// Typed lengths accept shop notation and arithmetic (see parseLength). Nothing here touches the DOM or Node built-ins.

export const PT_PER_IN = 72;
export const MM_PER_IN = 25.4;

/**
 * The longest length (inches) a person may type, either way (-10,000 to 10,000 in, 833 ft). Every length field, Document Setup and
 * the shape dialogs refuse anything beyond it in plain words, so a slip of the keyboard never makes a drawing no program can show.
 */
export const MAX_LENGTH = 10000;

/** True when a length in inches is a number within +-MAX_LENGTH. */
export const withinMaxLength = (inches) => Number.isFinite(inches) && Math.abs(inches) <= MAX_LENGTH;

/** The display units of prefs.units: inches as fractions, inches as decimals, millimeters, points. */
export const LENGTH_UNITS = ['frac', 'dec', 'mm', 'pt'];

export const inToMm = (inches) => inches * MM_PER_IN;
export const mmToIn = (mm) => mm / MM_PER_IN;
export const inToPt = (inches) => inches * PT_PER_IN;
export const ptToIn = (pt) => pt / PT_PER_IN;

/** Inches per one of each typed unit. */
const IN_PER = { in: 1, ft: 12, yd: 36, mm: 1 / MM_PER_IN, cm: 10 / MM_PER_IN, m: 1000 / MM_PER_IN, pt: 1 / PT_PER_IN };

/** Inches per one display unit (what a bare typed number means). */
function bareFactor(units) {
  if (units === 'mm') return IN_PER.mm;
  if (units === 'pt') return IN_PER.pt;
  return 1;
}

// ---------------------------------------------------------------------------------------------------------------
// formatting

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Fixed decimals, no "-0.0000", and never exponent notation (toFixed switches to it at 1e21: BigInt writes every digit). */
function fixed(v, places) {
  const s = Math.abs(v) >= 1e21 ? BigInt(v).toString() : v.toFixed(places);
  return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s;
}

/** Up to `places` decimals with trailing zeros trimmed, no "-0". */
function trimmed(v, places) {
  let s = fixed(v, places);
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s;
}

const clampPlaces = (p, dflt) => {
  const n = Math.round(Number(p));
  return Number.isFinite(n) ? Math.min(8, Math.max(0, n)) : dflt;
};

/**
 * Inches as text for a field or the status bar.
 *  units 'frac' (default): `3 1/8"`, `1/2"`, `3"`, `0"`, `-3 1/8"` when the value is a multiple of 1/denom within 1e-7
 *    (fraction reduced: 8/64 shows as 1/8), otherwise up to `places` decimals: `3.1234"`.
 *  units 'dec': up to `places` decimals: `3.125"`.   'mm': `79.375 mm`.   'pt': `225 pt`.
 * Decimals never end in a zero (`10.06"`, not `10.0600"`) and the text never uses exponent notation, however large the number
 * (`1000000000000000000000"`). Non-finite input gives ''.
 */
export function formatLength(inches, { units = 'frac', denom = 64, places = 4 } = {}) {
  if (!Number.isFinite(inches)) return '';
  const pl = clampPlaces(places, 4);
  if (units === 'mm') return `${trimmed(inches * MM_PER_IN, pl)} mm`;
  if (units === 'pt') return `${trimmed(inches * PT_PER_IN, pl)} pt`;
  if (units === 'dec' || units === 'in') return `${trimmed(inches, pl)}"`;
  const den = Math.max(1, Math.round(Number(denom)) || 64);
  const q = Math.abs(inches);
  if (q >= 1e9) return `${trimmed(inches, pl)}"`; // far beyond any drawing (and past what a double holds in sixty-fourths): plain digits
  const n = Math.round(q * den);
  if (Math.abs(q - n / den) <= 1e-7) {
    if (n === 0) return '0"';
    const whole = Math.floor(n / den);
    let num = n % den;
    let d = den;
    const g = gcd(num, d);
    num /= g;
    d /= g;
    const sign = inches < 0 ? '-' : '';
    if (!num) return `${sign}${whole}"`;
    if (!whole) return `${sign}${num}/${d}"`;
    return `${sign}${whole} ${num}/${d}"`;
  }
  return `${trimmed(inches, pl)}"`;
}

/** Stroke widths and dash lengths (stored in inches) as points: `1 pt`, `0.25 pt`. */
export function formatPt(inches, places = 3) {
  if (!Number.isFinite(inches)) return '';
  return `${trimmed(inches * PT_PER_IN, clampPlaces(places, 3))} pt`;
}

/** Degrees at the UI: `90°`, `-45.5°`. Radians in, text out. */
export function formatAngle(rad, { places = 2 } = {}) {
  if (!Number.isFinite(rad)) return '';
  return `${trimmed((rad * 180) / Math.PI, clampPlaces(places, 2))}°`;
}

// ---------------------------------------------------------------------------------------------------------------
// parsing: a tiny recursive-descent calculator over "literals" (lengths or angles)

/** { v, explicit }: explicit values carry their unit already (v in the base unit: inches or radians); bare ones are raw. */
const bare = (v) => ({ v, explicit: false });
const explicit = (v) => ({ v, explicit: true });
const NAN = explicit(NaN);

const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';

class Calc {
  /** literal(calc) parses one operand at the current position; f = base units per bare unit. */
  constructor(text, literal, f) {
    this.s = text;
    this.i = 0;
    this.literal = literal;
    this.f = f;
  }

  peek() {
    return this.s[this.i];
  }

  ws() {
    while (this.s[this.i] === ' ') this.i++;
  }

  run() {
    const r = this.expr();
    this.ws();
    if (this.i !== this.s.length) return NaN;
    const v = r.explicit ? r.v : r.v * this.f;
    return Number.isFinite(v) ? v : NaN;
  }

  asBase(a) {
    return a.explicit ? a.v : a.v * this.f;
  }

  expr() {
    let left = this.term();
    for (;;) {
      const save = this.i;
      this.ws();
      const c = this.peek();
      if (c === '+' || c === '-') {
        this.i++;
        const right = this.term();
        left = this.addSub(left, right, c === '+' ? 1 : -1);
      } else {
        this.i = save;
        return left;
      }
    }
  }

  addSub(a, b, sign) {
    if (!a.explicit && !b.explicit) return bare(a.v + sign * b.v);
    return explicit(this.asBase(a) + sign * this.asBase(b));
  }

  term() {
    let left = this.factor();
    for (;;) {
      const save = this.i;
      this.ws();
      const c = this.peek();
      if (c === '*' || c === '/') {
        this.i++;
        const right = this.factor();
        left = c === '*' ? this.mul(left, right) : this.div(left, right);
      } else {
        this.i = save;
        return left;
      }
    }
  }

  // a length times a bare number is a length; length times length (an area) is not a length; bare times bare stays bare
  mul(a, b) {
    if (a.explicit && b.explicit) return NAN;
    return a.explicit || b.explicit ? explicit(a.v * b.v) : bare(a.v * b.v);
  }

  div(a, b) {
    if (!(b.v !== 0)) return NAN;
    if (a.explicit && !b.explicit) return explicit(a.v / b.v);
    if (!a.explicit && !b.explicit) return bare(a.v / b.v);
    return NAN; // length / length is a ratio, bare / length is a reciprocal length: neither is a length
  }

  factor() {
    this.ws();
    const c = this.peek();
    if (c === '-' || c === '+') {
      this.i++;
      const f = this.factor();
      return c === '-' ? { v: -f.v, explicit: f.explicit } : f;
    }
    if (c === '(') {
      this.i++;
      const v = this.expr();
      this.ws();
      if (this.peek() !== ')') return NAN;
      this.i++;
      return v;
    }
    return this.literal(this);
  }

  /** digits with an optional decimal part, or .75 -> { v, int } | null */
  number() {
    const m = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(this.s.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    return { v: Number(m[0]), int: /^\d+$/.test(m[0]) };
  }

  /**
   * A number as typed in the shop: 6.5, 6 1/2, 6-1/2 (hyphen attached, no spaces), 1/2. Returns NaN when there is none.
   * A hyphen with a space before it is a minus, never part of the number.
   */
  mixed() {
    const n = this.number();
    if (!n) return NaN;
    if (!n.int) return n.v;
    if (this.peek() === '/' && isDigit(this.s[this.i + 1])) {
      this.i++;
      const d = this.number();
      return d && d.int && d.v !== 0 ? n.v / d.v : NaN;
    }
    const save = this.i;
    if (this.peek() === ' ') this.ws();
    else if (this.peek() === '-') this.i++;
    else return n.v;
    if (isDigit(this.peek())) {
      const m = this.number();
      if (m && m.int && this.peek() === '/' && isDigit(this.s[this.i + 1])) {
        this.i++;
        const d = this.number();
        if (d && d.int && d.v !== 0) return n.v + m.v / d.v;
        return NaN;
      }
    }
    this.i = save;
    return n.v;
  }

  /** The unit that follows a number (spaces allowed before it), or null. Quote marks: " inches, ' feet. */
  unit() {
    const save = this.i;
    this.ws();
    const c = this.peek();
    if (c === '"') {
      this.i++;
      return 'in';
    }
    if (c === "'") {
      this.i++;
      return 'ft';
    }
    const m = /^(inches|inch|in|feet|foot|ft|yd|mm|cm|pts|pt|points|point|m)(?![a-z])/.exec(this.s.slice(this.i));
    if (m) {
      const name = { inches: 'in', inch: 'in', feet: 'ft', foot: 'ft', pts: 'pt', points: 'pt', point: 'pt' }[m[1]] ?? m[1];
      this.i += m[0].length;
      return name;
    }
    this.i = save;
    return null;
  }
}

/** One length: 3-1/8, 2'-6 1/2", 25mm, 2.5 cm, 36pt, .75 ... */
function lengthLiteral(calc) {
  calc.ws();
  const v = calc.mixed();
  if (Number.isNaN(v)) return NAN;
  const u = calc.unit();
  if (u === null) return bare(v);
  if (u !== 'ft') return explicit(v * IN_PER[u]);
  // feet, then an optional inches part: 2'6"  2' 6"  2'-6 1/2"  2ft 6in
  let total = v * 12;
  const save = calc.i;
  if (calc.peek() === '-') calc.i++;
  else calc.ws();
  if (isDigit(calc.peek()) || calc.peek() === '.') {
    const inches = calc.mixed();
    if (!Number.isNaN(inches)) {
      const save2 = calc.i;
      const u2 = calc.unit();
      if (u2 === null || u2 === 'in') return explicit(total + inches);
      calc.i = save2;
    }
  }
  calc.i = save;
  return explicit(total);
}

const normalize = (text) =>
  String(text ?? '')
    .replace(/[″”“]/g, '"')
    .replace(/[′’‘]/g, "'")
    .replace(/[×✕]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/\s/g, ' ')
    .toLowerCase()
    .trim();

/**
 * Typed text -> inches, or NaN when it is not a length.
 *  Shop notation: `3-1/8` and `3 1/8` (three and an eighth), `1/2`, `.75`, `2'-6 1/2"`, `2'6"`, `2' 6"`, `5'`, `2ft 6in`,
 *  `25mm`, `2.5cm`, `1.2m`, `36pt`, `1.5in`.
 *  Arithmetic with + - * / and brackets: `3 1/2" + 1/4"`, `10" / 4`, `2 * 3.5"`. A minus needs spaces around it
 *  (`10 - 2`), because a hyphen without spaces joins feet to inches or a whole number to its fraction.
 *  A bare number is in the display unit `units` ('frac' / 'dec' = inches, 'mm', 'pt'); in a product or quotient a bare
 *  number is a plain factor (`2" * 3` is 6"); length times length is not a length (NaN).
 */
export function parseLength(str, { units = 'frac' } = {}) {
  const text = normalize(str);
  if (!text) return NaN;
  return new Calc(text, lengthLiteral, bareFactor(units)).run();
}

/** Stroke widths and dash lengths: like parseLength with bare numbers in points. Returns inches or NaN. */
export function parsePt(str) {
  return parseLength(str, { units: 'pt' });
}

/** One angle: 90, 45.5°, 1.2 rad, pi, 2pi, pi/2 handled by the calculator. Base unit radians; bare numbers are degrees. */
function angleLiteral(calc) {
  calc.ws();
  const rest = calc.s.slice(calc.i);
  const num = calc.number();
  if (!num) {
    const m = /^(pi|π)(?![a-z])/.exec(rest);
    if (!m) return NAN;
    calc.i += m[0].length;
    return explicit(Math.PI);
  }
  const save = calc.i;
  calc.ws();
  const m = /^(°|degrees|degree|deg|radians|radian|rad|r|pi|π)(?![a-z])/.exec(calc.s.slice(calc.i));
  if (!m) {
    calc.i = save;
    return bare(num.v);
  }
  calc.i += m[0].length;
  if (m[1] === 'rad' || m[1] === 'radian' || m[1] === 'radians' || m[1] === 'r') return explicit(num.v);
  if (m[1] === 'pi' || m[1] === 'π') return explicit(num.v * Math.PI);
  return explicit((num.v * Math.PI) / 180);
}

/** Typed text -> radians, or NaN. Bare numbers are degrees; `90`, `45.5°`, `1.5708 rad`, `pi/2`, `45 + 45`, `360 / 8`. */
export function parseAngle(str) {
  const text = normalize(str);
  if (!text) return NaN;
  return new Calc(text, angleLiteral, Math.PI / 180).run();
}

// ---------------------------------------------------------------------------------------------------------------
// coordinates

const coordsOf = (prefs) => (prefs && prefs.coords === 'down' ? 'down' : 'cad');

/**
 * Document point (inches, Y up) -> the numbers the user reads, relative to the artboard `ab` ({ x, y, w, h }):
 * prefs.coords 'cad' (default) = origin at the artboard's bottom-left, Y up; 'down' = origin top-left, Y down.
 */
export function toDisplay(pt, ab, prefs) {
  const dx = pt[0] - ab.x;
  return coordsOf(prefs) === 'down' ? [dx, ab.y + ab.h - pt[1]] : [dx, pt[1] - ab.y];
}

/** The inverse of toDisplay: what the user typed -> document point. */
export function fromDisplay(pt, ab, prefs) {
  return coordsOf(prefs) === 'down' ? [pt[0] + ab.x, ab.y + ab.h - pt[1]] : [pt[0] + ab.x, pt[1] + ab.y];
}

/**
 * A difference (a move distance, width, height) as the user reads it: dx is the same in both styles, dy flips sign in the
 * 'down' style (moving up the page is a negative Y).
 */
export function toDisplayDelta(d, prefs) {
  return coordsOf(prefs) === 'down' ? [d[0], -d[1]] : [d[0], d[1]];
}

/** The inverse of toDisplayDelta (the same flip). */
export function fromDisplayDelta(d, prefs) {
  return toDisplayDelta(d, prefs);
}
