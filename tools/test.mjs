// Tests for the pure logic in index.html. Run: node tools/test.mjs
// Extracts the inline scripts (word list, then app) and evaluates them in a
// vm context without a DOM, so only the pure functions are exercised.
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "index.html"), "utf8");
const script = (id) => {
  const m = html.match(new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`));
  assert.ok(m, `script#${id} not found`);
  return m[1];
};

const ctx = vm.createContext({});
vm.runInContext(script("words"), ctx);
const L = vm.runInContext(
  script("app") +
    `\n;({ keystrokes, hasShiftKey, randomBelow, bitsPerWord, totalBits, floorTo, levelFor, gaugeGeometry,
        crackSeconds, groverSeconds, levelText, formatKoreanNumber, formatDuration, parseRate,
        crackSentence, groverSentence, parseCount, crackCostUSD, formatCost, costSentence,
        normalizeSeparator, clampCount, poolFor, pickWords, buildPassphrase,
        FREE_WORDS, SHIFT_WORDS, RATE_PRESETS, GROVER_RATE, TEN_YEARS, THIRTY_DAYS, YEAR_SECONDS, MIN_WORDS, MAX_WORDS, DEFAULT_WORDS })`,
  ctx,
);

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("ok   " + name);
  } catch (e) {
    failed++;
    console.log("FAIL " + name + "\n     " + String(e.message).split("\n").join("\n     "));
  }
}
// Values built inside the vm context have foreign prototypes; compare as JSON.
const same = (a, b, msg) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b, msg);
const near = (a, b, rel = 1e-9) => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${a} !~ ${b}`);

// ---------------------------------------------------------------- keystrokes
test("keystrokes: sample words from the design", () => {
  const cases = { 사과: "tkrhk", 나무: "skan", 구름: "rnfma", 편지: "vuswl", 바다: "qkek", 연필: "dusvlf" };
  for (const [w, k] of Object.entries(cases)) assert.equal(L.keystrokes(w), k, w);
});
test("keystrokes: every shifted jamo gives its capital", () => {
  assert.equal(L.keystrokes("까"), "Rk");
  assert.equal(L.keystrokes("따"), "Ek");
  assert.equal(L.keystrokes("빠"), "Qk");
  assert.equal(L.keystrokes("싸"), "Tk");
  assert.equal(L.keystrokes("짜"), "Wk");
  assert.equal(L.keystrokes("애"), "do");
  assert.equal(L.keystrokes("얘"), "dO");
  assert.equal(L.keystrokes("예"), "dP");
  assert.equal(L.keystrokes("꽃"), "Rhc");
  assert.equal(L.keystrokes("쌍"), "Tkd");
});
test("keystrokes: compound vowels expand to two keys", () => {
  assert.equal(L.keystrokes("와"), "dhk");
  assert.equal(L.keystrokes("왜"), "dho");
  assert.equal(L.keystrokes("외"), "dhl");
  assert.equal(L.keystrokes("워"), "dnj");
  assert.equal(L.keystrokes("웨"), "dnp");
  assert.equal(L.keystrokes("위"), "dnl");
  assert.equal(L.keystrokes("의"), "dml");
});
test("keystrokes: compound finals expand to two keys", () => {
  assert.equal(L.keystrokes("값"), "rkqt");
  assert.equal(L.keystrokes("닭"), "ekfr");
  assert.equal(L.keystrokes("앉"), "dksw");
  assert.equal(L.keystrokes("얹"), "djsw");
  assert.equal(L.keystrokes("삶"), "tkfa");
  assert.equal(L.keystrokes("핥"), "gkfx");
  assert.equal(L.keystrokes("읊"), "dmfv");
  assert.equal(L.keystrokes("없"), "djqt");
  assert.equal(L.keystrokes("밖"), "qkR");
  assert.equal(L.keystrokes("있"), "dlT");
});
test("keystrokes: first and last syllable of the Hangul block", () => {
  assert.equal(L.keystrokes("가"), "rk");
  assert.equal(L.keystrokes("힣"), "glg");
});
test("keystrokes: non-syllables are rejected", () => {
  assert.throws(() => L.keystrokes("ㄱ"), { name: "RangeError" });
  assert.throws(() => L.keystrokes("a"), { name: "RangeError" });
});
test("hasShiftKey: detects R E Q T W O P only", () => {
  for (const k of "REQTWOP") assert.equal(L.hasShiftKey("a" + k + "b"), true, k);
  assert.equal(L.hasShiftKey("tkrhk"), false);
  assert.equal(L.hasShiftKey("dusvlf"), false);
  // Capitals that are never produced by the layout are not shift keys here.
  assert.equal(L.hasShiftKey(""), false);
});

// ------------------------------------------------------------ random sampling
test("randomBelow: values below the bound pass through modulo n", () => {
  assert.equal(L.randomBelow(10, () => 0), 0);
  assert.equal(L.randomBelow(10, () => 7), 7);
  assert.equal(L.randomBelow(10, () => 23), 3);
});
test("randomBelow: values at or above the largest multiple are rejected", () => {
  const n = 6001;
  const limit = n * Math.floor(2 ** 32 / n);
  assert.ok(limit < 2 ** 32);
  const seq = [limit, limit + 1, 2 ** 32 - 1, 5];
  let calls = 0;
  assert.equal(L.randomBelow(n, () => seq[calls++]), 5);
  assert.equal(calls, 4);
  assert.equal(L.randomBelow(n, () => limit - 1), n - 1); // last accepted value
});
test("randomBelow: exhaustive uniformity on a small range", () => {
  for (const [n, range] of [[3, 8], [5, 16], [6, 6], [7, 64], [1, 4]]) {
    const counts = new Array(n).fill(0);
    for (let x = 0; x < range; x++) {
      // feed each raw value once; rejected values retry with 0 (not counted)
      let first = true;
      const v = L.randomBelow(n, () => (first ? ((first = false), x) : 0), range);
      if (x < n * Math.floor(range / n)) counts[v]++;
    }
    const expected = Math.floor(range / n);
    same(counts, new Array(n).fill(expected), `n=${n} range=${range}`);
  }
});
test("randomBelow: n=1 returns 0 and bad bounds throw", () => {
  assert.equal(L.randomBelow(1, () => 12345), 0);
  for (const bad of [0, -1, 1.5, NaN, Infinity, 2 ** 32 + 1]) assert.throws(() => L.randomBelow(bad, () => 0), { name: "RangeError" }, String(bad));
});
test("randomBelow: default source stays in range (real crypto)", () => {
  const { webcrypto } = globalThis.crypto ? { webcrypto: globalThis.crypto } : {};
  const src = webcrypto ? () => webcrypto.getRandomValues(new Uint32Array(1))[0] : () => 0;
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = L.randomBelow(6001, src);
    assert.ok(Number.isInteger(v) && v >= 0 && v < 6001);
    seen.add(v);
  }
  assert.ok(seen.size > 1500);
});
test("pickWords: draws `count` words from the pool via the supplied source", () => {
  const pool = ["a", "b", "c", "d"];
  const seq = [0, 3, 2, 1, 1];
  let i = 0;
  same(L.pickWords(pool, 5, () => seq[i++]), ["a", "d", "c", "b", "b"]);
});

// ------------------------------------------------------------------- entropy
test("bitsPerWord and totalBits", () => {
  near(L.bitsPerWord(4096), 12);
  near(L.bitsPerWord(6784), Math.log2(6784));
  near(L.totalBits(4096, 6), 72);
  near(L.totalBits(8278, 20), 20 * Math.log2(8278));
});
test("floorTo never overstates", () => {
  assert.equal(L.floorTo(77.52, 1), "77.5");
  assert.equal(L.floorTo(76.999, 1), "76.9");
  assert.equal(L.floorTo(12.9248, 2), "12.92");
  assert.equal(L.floorTo(64, 1), "64.0");
  assert.equal(L.floorTo(77, 1), "77.0");
});

// ------------------------------------------- status from crack time (rate-based)
test("time constants: 365.25-day years, same as the duration code", () => {
  assert.equal(L.YEAR_SECONDS, 365.25 * 86400);
  assert.equal(L.TEN_YEARS, 10 * 365.25 * 86400);
  assert.equal(L.THIRTY_DAYS, 30 * 86400);
});
test("levelFor: boundaries (10 years is green, 30 days is yellow)", () => {
  assert.equal(L.levelFor(L.TEN_YEARS), "green");
  assert.equal(L.levelFor(L.TEN_YEARS * (1 + 1e-12)), "green");
  assert.equal(L.levelFor(L.TEN_YEARS * (1 - 1e-12)), "yellow");
  assert.equal(L.levelFor(L.THIRTY_DAYS), "yellow");
  assert.equal(L.levelFor(L.THIRTY_DAYS * (1 + 1e-12)), "yellow");
  assert.equal(L.levelFor(L.THIRTY_DAYS * (1 - 1e-12)), "red");
  assert.equal(L.levelFor(0), "red");
  assert.equal(L.levelFor(Infinity), "green");
});
test("levelFor with each preset rate (12 bits per word)", () => {
  const lv = (rate, n) => L.levelFor(L.crackSeconds(L.totalBits(4096, n), rate));
  const row = (rate) => [3, 4, 5, 6, 7].map((n) => lv(rate, n)[0]).join("");
  assert.equal(row(10), "ggggg");      // online: 36 bits already lasts years
  assert.equal(row(2000), "ygggg"); // slow hash: 36 bits is under 40.2
  assert.equal(row(3e10), "rrygg");    // 60 bits is under 64.0, over 57.1
  assert.equal(row(3e14), "rrryg");    // 72 bits is under 77.3, over 70.4
});
test("levelFor: a faster environment never improves the status", () => {
  const order = { red: 0, yellow: 1, green: 2 };
  const rates = L.RATE_PRESETS.filter((p) => p.rate).map((p) => p.rate).sort((a, b) => a - b);
  for (let n = 3; n <= 20; n++) {
    let prev = 3;
    for (const r of rates) {
      const cur = order[L.levelFor(L.crackSeconds(L.totalBits(6784, n), r))];
      assert.ok(cur <= prev, `n=${n} rate=${r}`);
      prev = cur;
    }
  }
});
test("levelText: vague wording, no bits, no numbers", () => {
  assert.equal(L.levelText("green"), "이 환경에서 안전합니다");
  assert.equal(L.levelText("yellow"), "이 환경에서 다소 약합니다");
  assert.equal(L.levelText("red"), "이 환경에서 취약합니다");
  for (const lv of ["green", "yellow", "red"]) {
    assert.ok(!/[0-9]|비트|권고선/.test(L.levelText(lv)), lv);
  }
});
test("page: status small print, details section, gauge without text, no footnote paragraphs", () => {
  assert.ok(html.includes("평균 해독 시간 10년 이상을 '안전'으로 본 임의의 평가입니다."));
  assert.match(html, /<details class="basis">\s*<summary>계산 기준과 가정<\/summary>/);
  const g = html.match(/<div id="gauge"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(g && /aria-hidden="true"/.test(g[0]));
  assert.equal(g[1].replace(/<span[^>]*><\/span>/g, "").trim(), "");
  assert.ok(html.indexOf('id="level"') < html.indexOf('id="gauge"') && html.indexOf('id="gauge"') < html.indexOf('id="level-note"'));
  assert.equal((html.match(/<details/g) || []).length, 1);
  for (const re of [/id="scale"/, /status-note/, /cost-note/, /class="hint"/, /※/, /권고선/]) {
    assert.equal(re.test(html.replace(/\/\* WORDLIST:BEGIN[\s\S]*?WORDLIST:END \*\//, "")), false, String(re));
  }
});

// ---------------------------------------------------------------- gauge
test("gaugeGeometry: positions in 0..100, ticks ordered, fill vs ticks matches level", () => {
  const rates = [...L.RATE_PRESETS.filter((p) => !p.custom).map((p) => p.rate), 1e-300, 1e308];
  for (const rate of rates) {
    for (const n of [3, 6, 20]) {
      for (const pool of [L.FREE_WORDS.length, L.FREE_WORDS.length + L.SHIFT_WORDS.length]) {
        const bits = L.totalBits(pool, n);
        const g = L.gaugeGeometry(bits, rate);
        const tag = `${rate} ${n} ${pool}`;
        for (const k of ["fill", "t30", "t10"]) assert.ok(g[k] >= 0 && g[k] <= 100, `${k} ${tag}`);
        assert.ok(g.t30 <= g.t10, "order " + tag);
        const lv = L.levelFor(L.crackSeconds(bits, rate));
        assert.equal(g.fill >= g.t10, lv === "green", "green " + tag);
        assert.equal(g.fill < g.t30, lv === "red", "red " + tag);
      }
    }
  }
});

// ---------------------------------------------------------------- crack time
test("crackSeconds = 2^(bits-1) / rate", () => {
  near(L.crackSeconds(10, 1), 512);
  near(L.crackSeconds(11, 2), 512);
  near(L.crackSeconds(1, 5), 0.2);
});
test("crackSeconds: 6 words of the Shift-free pool at 300 trillion/s is a few years", () => {
  const years = L.crackSeconds(L.totalBits(L.FREE_WORDS.length, 6), 3e14) / L.YEAR_SECONDS;
  assert.ok(years > 1 && years < 10, String(years));
});
test("groverSeconds = (pi/4) * 2^(bits/2) / 10000", () => {
  assert.equal(L.GROVER_RATE, 1e4);
  near(L.groverSeconds(20), (Math.PI / 4) * 1024 / 1e4);
  near(L.groverSeconds(0), Math.PI / 4 / 1e4);
});
test("groverSeconds: 6 words of the Shift-free pool is under two years", () => {
  const years = L.groverSeconds(L.totalBits(L.FREE_WORDS.length, 6)) / L.YEAR_SECONDS;
  assert.ok(years > 0.3 && years < 2, String(years));
});

// ---------------------------------------------------------------- crack cost
test("crackCostUSD: hand-computed values", () => {
  // 33 bits = 2^32 guesses on average; at the PBKDF2 speed that is exactly 6 USD.
  near(L.crackCostUSD(33, 111500), 6);
  // 75 bits: 2^74 / 2^32 = 2^42 blocks of 6 USD, scaled by 111500 / 3e10.
  near(L.crackCostUSD(75, 3e10), Math.pow(2, 42) * 6 * (111500 / 3e10), 1e-12);
  assert.equal(L.formatCost(L.crackCostUSD(75, 3e10)), "약 9,810만 달러");
  // twice the speed per GPU, half the cost
  near(L.crackCostUSD(60, 4000), L.crackCostUSD(60, 2000) / 2);
  // one more bit doubles it
  near(L.crackCostUSD(61, 2000), L.crackCostUSD(60, 2000) * 2);
});
test("crackCostUSD: the 10,000-GPU preset costs the same as one fast-hash GPU", () => {
  const fast1 = L.RATE_PRESETS.find((p) => p.rate === 3e10);
  const fast10k = L.RATE_PRESETS.find((p) => p.rate === 3e14);
  assert.equal(fast10k.rate / fast10k.gpuRate, 10000);
  assert.equal(fast1.gpuRate, 3e10);
  assert.equal(fast10k.gpuRate, 3e10);
  for (const bits of [40, 66.5, 76, 90]) {
    assert.equal(L.crackCostUSD(bits, fast10k.gpuRate), L.crackCostUSD(bits, fast1.gpuRate));
  }
  // time differs by the GPU count, cost does not
  near(L.crackSeconds(76, fast1.rate) / L.crackSeconds(76, fast10k.rate), 10000);
});
test("RATE_PRESETS: cost only for the three offline presets", () => {
  const withCost = L.RATE_PRESETS.filter((p) => p.gpuRate).map((p) => p.rate);
  same(withCost, [2000, 3e10, 3e14]);
  assert.equal(L.RATE_PRESETS.find((p) => p.rate === 10).gpuRate, undefined);
  assert.equal(L.RATE_PRESETS.find((p) => p.custom).gpuRate, undefined);
});
test("formatCost: below one dollar, ordinary, Korean units, out of range", () => {
  assert.equal(L.formatCost(0), "1달러 미만");
  assert.equal(L.formatCost(0.99), "1달러 미만");
  assert.equal(L.formatCost(L.crackCostUSD(20, 3e10)), "1달러 미만");
  assert.equal(L.formatCost(1), "약 1달러");
  assert.equal(L.formatCost(12.34), "약 12달러");
  assert.equal(L.formatCost(2.5e8), "약 2억 5,000만 달러");
  assert.equal(L.formatCost(1e12), "약 1조 달러");
  assert.equal(L.formatCost(150), "약 150달러");
  assert.match(L.formatCost(Infinity), /범위/);
  assert.match(L.formatCost(NaN), /범위/);
});
test("costSentence: plain sentence, no GPU parenthetical", () => {
  assert.equal(L.costSentence(2.5e8), "평균 해독 비용(추정): 약 2억 5,000만 달러");
  assert.match(L.costSentence(Infinity), /범위/);
});

// ----------------------------------------------------------- Korean numbers
test("formatKoreanNumber: small numbers", () => {
  assert.equal(L.formatKoreanNumber(1), "1");
  assert.equal(L.formatKoreanNumber(1.5), "1.5");
  assert.equal(L.formatKoreanNumber(10), "10");
  assert.equal(L.formatKoreanNumber(2000), "2,000");
  assert.equal(L.formatKoreanNumber(9990), "9,990");
  assert.equal(L.formatKoreanNumber(9999), "1만"); // rounds up to 3 significant digits first
  assert.equal(L.formatKoreanNumber(0.25), "0.25");
});
test("formatKoreanNumber: 만, 억, 조, 경 groups", () => {
  assert.equal(L.formatKoreanNumber(1e4), "1만");
  assert.equal(L.formatKoreanNumber(12000), "1만 2,000");
  assert.equal(L.formatKoreanNumber(1e8), "1억");
  assert.equal(L.formatKoreanNumber(3e10), "300억");
  assert.equal(L.formatKoreanNumber(1e12), "1조");
  assert.equal(L.formatKoreanNumber(3e14), "300조");
  assert.equal(L.formatKoreanNumber(1.5e12), "1조 5,000억");
  assert.equal(L.formatKoreanNumber(1e16), "1경");
  assert.equal(L.formatKoreanNumber(3.14e11), "3,140억");
});
test("formatKoreanNumber: rounds to 3 significant digits by default", () => {
  assert.equal(L.formatKoreanNumber(123456789), "1억 2,300만");
  assert.equal(L.formatKoreanNumber(123456789, 12), "1억 2,345만 6,789");
});
test("formatKoreanNumber: larger units up to 무량대수, then powers of ten", () => {
  assert.equal(L.formatKoreanNumber(1e20), "1해");
  assert.equal(L.formatKoreanNumber(1e24), "1자");
  assert.equal(L.formatKoreanNumber(1e28), "1양");
  assert.equal(L.formatKoreanNumber(1e32), "1구");
  assert.equal(L.formatKoreanNumber(1e36), "1간");
  assert.equal(L.formatKoreanNumber(1e40), "1정");
  assert.equal(L.formatKoreanNumber(1e44), "1재");
  assert.equal(L.formatKoreanNumber(1e48), "1극");
  assert.equal(L.formatKoreanNumber(1e52), "1항하사");
  assert.equal(L.formatKoreanNumber(1e56), "1아승기");
  assert.equal(L.formatKoreanNumber(1e60), "1나유타");
  assert.equal(L.formatKoreanNumber(1e64), "1불가사의");
  assert.equal(L.formatKoreanNumber(1e68), "1무량대수");
  assert.equal(L.formatKoreanNumber(1.25e75), "1.25×10^75");
  assert.equal(L.formatKoreanNumber(1e100), "1×10^100");
});

// ------------------------------------------------------------- durations
test("formatDuration: under one second", () => {
  assert.equal(L.formatDuration(0), "1초 미만");
  assert.equal(L.formatDuration(0.999), "1초 미만");
});
test("formatDuration: seconds, minutes, hours, days, years", () => {
  assert.equal(L.formatDuration(1), "약 1초");
  assert.equal(L.formatDuration(42), "약 42초");
  assert.equal(L.formatDuration(90), "약 1.5분");
  assert.equal(L.formatDuration(600), "약 10분");
  assert.equal(L.formatDuration(3600 * 5), "약 5시간");
  assert.equal(L.formatDuration(86400 * 3), "약 3일");
  assert.equal(L.formatDuration(86400 * 100), "약 100일");
  assert.equal(L.formatDuration(31557600), "약 1년");
  assert.equal(L.formatDuration(31557600 * 11.4), "약 11년");
  assert.equal(L.formatDuration(31557600 * 1.2), "약 1.2년");
});
test("formatDuration: rounding that reaches the next unit moves up", () => {
  assert.equal(L.formatDuration(59.7), "약 1분");
  assert.equal(L.formatDuration(3599), "약 1시간");
});
test("formatDuration: big numbers use Korean units with a space before 년", () => {
  assert.equal(L.formatDuration(31557600 * 3.14e11), "약 3,140억 년");
  assert.equal(L.formatDuration(31557600 * 1e12), "약 1조 년");
  assert.equal(L.formatDuration(31557600 * 2.5e4), "약 2만 5,000년");
  assert.equal(L.formatDuration(31557600 * 1.2e75), "약 1.2×10^75년");
});
test("formatDuration: non-finite input is reported, not printed as Infinity", () => {
  assert.match(L.formatDuration(Infinity), /범위/);
  assert.match(L.formatDuration(NaN), /범위/);
});

// ---------------------------------------------------------- custom rate
test("parseRate: plain numbers, decimals, exponents", () => {
  const ok = (s, v) => {
    const r = L.parseRate(s);
    assert.equal(r.ok, true, s);
    near(r.value, v);
  };
  ok("1000", 1000);
  ok(" 42 ", 42);
  ok("1e12", 1e12);
  ok("1E12", 1e12);
  ok("2.5e3", 2500);
  ok("1e+3", 1000);
  ok("0.5", 0.5);
  ok(".5", 0.5);
  ok("5.", 5);
  ok("+7", 7);
  ok("1e-3", 0.001);
});
test("parseRate: invalid and non-positive input is rejected", () => {
  for (const s of ["", "   ", "abc", "1e", "e5", "1,000", "0x10", "1 000", "--1", "1e12x", "NaN", "Infinity", "-Infinity", "1/2", "٣"]) {
    assert.equal(L.parseRate(s).ok, false, JSON.stringify(s));
  }
  for (const s of ["0", "0.0", "-1", "-1e3", "1e-999"]) assert.equal(L.parseRate(s).ok, false, s);
  assert.equal(L.parseRate("1e999").ok, false);
  assert.equal(L.parseRate(null).ok, false);
  assert.equal(L.parseRate(undefined).ok, false);
});
test("parseRate + formatKoreanNumber: the reading shown beside the input", () => {
  assert.equal(L.formatKoreanNumber(L.parseRate("1e12").value, 12), "1조");
  assert.equal(L.formatKoreanNumber(L.parseRate("2500").value, 12), "2,500");
});
test("RATE_PRESETS: design values and default", () => {
  const rates = L.RATE_PRESETS.filter((p) => p.rate).map((p) => p.rate);
  same(rates, [10, 2000, 3e10, 3e14]);
  assert.equal(L.RATE_PRESETS.find((p) => p.default).rate, 3e10);
  assert.equal(L.RATE_PRESETS.filter((p) => p.default).length, 1);
  assert.equal(L.RATE_PRESETS.filter((p) => p.custom).length, 1);
});

// ------------------------------------------------------------ separator etc.
test("normalizeSeparator: at most one character, empty allowed", () => {
  assert.equal(L.normalizeSeparator("-"), "-");
  assert.equal(L.normalizeSeparator(""), "");
  assert.equal(L.normalizeSeparator(" "), " ");
  assert.equal(L.normalizeSeparator("ab"), "b");
  assert.equal(L.normalizeSeparator("x😀"), "😀");
  assert.equal(L.normalizeSeparator(null), "");
  assert.equal(L.normalizeSeparator(undefined), "");
});
test("normalizeSeparator: new character replaces the old one", () => {
  assert.equal(L.normalizeSeparator("-_", "-"), "_");
  assert.equal(L.normalizeSeparator("_-", "-"), "_");
  assert.equal(L.normalizeSeparator("-😀", "-"), "😀");
  assert.equal(L.normalizeSeparator("😀", "-"), "😀");
  assert.equal(L.normalizeSeparator("", "-"), "");
  assert.equal(L.normalizeSeparator(" ", "-"), " ");
  assert.equal(L.normalizeSeparator("- ", "-"), " ");
  assert.equal(L.normalizeSeparator("-abc", "-"), "c");
  assert.equal(L.normalizeSeparator("abc", "-"), "c");
  assert.equal(Array.from(L.normalizeSeparator("abc", "")).length, 1);
});
test("crackSentence / groverSentence: out-of-range is one grammatical sentence", () => {
  const c = L.crackSentence(Infinity);
  assert.equal(c, "이 환경에서는 해독 시간이 계산 범위를 넘을 만큼 깁니다.");
  assert.ok(!c.includes("걸립니다"));
  assert.equal(L.crackSentence(100), "이 환경에서 해독하는 데 평균 " + L.formatDuration(100) + " 걸립니다.");
  const g = L.groverSentence(Infinity, "1만");
  assert.ok(g.includes("계산 범위를 넘을 만큼 깁니다") && !g.includes("최소"));
  assert.ok(L.groverSentence(100, "1만").endsWith("최소 " + L.formatDuration(100)));
});
test("separator change keeps the words and only rebuilds the keystrokes", () => {
  const words = ["사과", "나무", "구름"];
  const before = words.slice();
  const dash = L.buildPassphrase(words, "-");
  const dot = L.buildPassphrase(words, ".");
  const none = L.buildPassphrase(words, "");
  same(words, before);
  assert.equal(dash.keys, "tkrhk-skan-rnfma");
  assert.equal(dot.keys, "tkrhk.skan.rnfma");
  assert.equal(none.keys, "tkrhkskanrnfma");
});
test("separator handlers re-render keys without regenerating words", () => {
  const app = script("app");
  const body = (name) => app.match(new RegExp(`el\\.sep\\.addEventListener\\("${name}"[\\s\\S]*?\\n  \\}\\);`))[0];
  for (const ev of ["input", "compositionend"]) {
    const b = body(ev);
    assert.ok(b.includes("renderKeys()") && !b.includes("generate()"), ev);
  }
});
test("parseCount: integers only", () => {
  assert.equal(L.parseCount("7"), 7);
  assert.equal(L.parseCount("25"), 25);
  assert.equal(L.parseCount("1e1"), 10);
  assert.equal(L.parseCount("7.5"), null);
  assert.equal(L.parseCount(""), null);
  assert.equal(L.parseCount("abc"), null);
});
test("clampCount: 25, 2, 7.5, empty, abc, 1e1 and fallback", () => {
  assert.equal(L.clampCount("25"), 20);
  assert.equal(L.clampCount("2"), 3);
  assert.equal(L.clampCount("7.5"), 7);
  assert.equal(L.clampCount("1e1"), 10);
  assert.equal(L.clampCount("", 9), 9);
  assert.equal(L.clampCount("abc", 9), 9);
});
test("clampCount: 3 to 20, default 6", () => {
  assert.equal(L.MIN_WORDS, 3);
  assert.equal(L.MAX_WORDS, 20);
  assert.equal(L.DEFAULT_WORDS, 6);
  assert.equal(L.clampCount("6"), 6);
  assert.equal(L.clampCount("2"), 3);
  assert.equal(L.clampCount("0"), 3);
  assert.equal(L.clampCount("-5"), 3);
  assert.equal(L.clampCount("21"), 20);
  assert.equal(L.clampCount("100"), 20);
  assert.equal(L.clampCount("7.9"), 7);
  assert.equal(L.clampCount(""), 6);
  assert.equal(L.clampCount("abc"), 6);
});
test("buildPassphrase: same separator in Hangul and keystrokes", () => {
  const p = L.buildPassphrase(["사과", "나무", "구름"], "-");
  assert.equal(p.hangul, "사과-나무-구름");
  assert.equal(p.keys, "tkrhk-skan-rnfma");
  const q = L.buildPassphrase(["사과", "나무"], "");
  assert.equal(q.hangul, "사과나무");
  assert.equal(q.keys, "tkrhkskan");
  const r = L.buildPassphrase(["사과", "나무"], " ");
  assert.equal(r.keys, "tkrhk skan");
  assert.equal(L.buildPassphrase(["사과", "나무"], "ab").keys, "tkrhkbskan");
});

// -------------------------------------------------------------- word data
test("word data: structure, no duplicates, correct Shift split", () => {
  const free = L.FREE_WORDS;
  const shift = L.SHIFT_WORDS;
  assert.ok(free.length > 5000 && free.length < 9000, String(free.length));
  assert.ok(shift.length > 300 && shift.length < 700, String(shift.length));
  const all = free.concat(shift);
  assert.equal(new Set(all).size, all.length, "duplicate words");
  assert.equal(new Set(all.map(L.keystrokes)).size, all.length, "keystroke duplicates");
  for (const w of free) assert.equal(L.hasShiftKey(L.keystrokes(w)), false, w);
  for (const w of shift) assert.equal(L.hasShiftKey(L.keystrokes(w)), true, w);
  for (const w of all) assert.match(w, /^[가-힣]{2,4}$/, w);
});
test("poolFor: toggle on gives the Shift-free pool, off gives everything", () => {
  const a = ["x", "y"];
  const b = ["z"];
  same(L.poolFor(a, b, true), ["x", "y"]);
  same(L.poolFor(a, b, false), ["x", "y", "z"]);
  assert.equal(L.poolFor(L.FREE_WORDS, L.SHIFT_WORDS, true).length, L.FREE_WORDS.length);
  assert.equal(L.poolFor(L.FREE_WORDS, L.SHIFT_WORDS, false).length, L.FREE_WORDS.length + L.SHIFT_WORDS.length);
});

// -------------------------------------------------------------- source scan
test("index.html does not hard-code a pool size", () => {
  const app = script("app");
  assert.equal(/7,?776/.test(app), false);
  assert.equal(/7,?776/.test(html.replace(/\/\* WORDLIST:BEGIN[\s\S]*?WORDLIST:END \*\//, "")), false);
});
test("exclude.txt words are absent from the embedded lists", () => {
  const ex = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "exclude.txt"), "utf8")
    .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const all = new Set(L.FREE_WORDS.concat(L.SHIFT_WORDS));
  assert.ok(ex.length > 100);
  assert.equal(new Set(ex).size, ex.length, "duplicate entries in exclude.txt");
  for (const w of ex) assert.equal(all.has(w), false, w);
});
test("index.html makes no network requests and avoids Math.random / storage", () => {
  for (const re of [/fetch\(/, /XMLHttpRequest/, /Math\.random/, /localStorage/, /sessionStorage/, /document\.cookie/, /<script[^>]+src=/, /<img/, /@import/, /url\(\s*['"]?https?:/]) {
    assert.equal(re.test(html), false, String(re));
  }
});

test("index.html has no external <link> other than rel=canonical", () => {
  for (const tag of html.match(/<link\b[^>]*>/g) || []) {
    if (/rel="canonical"/.test(tag)) continue;
    assert.equal(/href="(https?:)?\/\//.test(tag), false, tag);
  }
});
test("canonical, og:url and JSON-LD url agree; og:image exists", () => {
  const URL_ = "https://limgit.github.io/passphrase/";
  const canon = html.match(/<link rel="canonical" href="([^"]+)">/);
  assert.ok(canon);
  assert.equal(canon[1], URL_);
  const ogUrl = html.match(/<meta property="og:url" content="([^"]+)">/);
  assert.ok(ogUrl);
  assert.equal(ogUrl[1], URL_);
  const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ld);
  const data = JSON.parse(ld[1]);
  assert.equal(data["@type"], "WebApplication");
  assert.equal(data.url, URL_);
  const img = html.match(/<meta property="og:image" content="([^"]+)">/);
  assert.ok(img);
  assert.equal(img[1], URL_ + "og.png");
  assert.ok(existsSync(join(dirname(fileURLToPath(import.meta.url)), "..", "og.png")), "og.png missing");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
