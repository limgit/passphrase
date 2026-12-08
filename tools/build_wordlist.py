#!/usr/bin/env python3
"""Build the passphrase word list and inject it into index.html.

Usage:
    python3 -I tools/build_wordlist.py KRDICT_JSON_ZIP FREQ_ZIP [--html index.html]
                                       [--exclude tools/exclude.txt]
                                       [--advanced-count 1000] [--dry-run]

KRDICT_JSON_ZIP  한국어기초사전 JSON dump (a ZIP of JSON files).
FREQ_ZIP         현대 국어 사용 빈도 조사 (2002) ZIP containing 단어_빈도색인.txt.

Python 3 standard library only. Output is deterministic: words are sorted by
code point, and frequency ties are broken by the word itself.
"""
import argparse
import json
import math
import re
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

ADVANCED_COUNT = 1000
SHIFT_KEYS = set("REQTWOP")
GRADES = {"초급": 0, "중급": 1, "고급": 2, "없음": 3}
BEGIN = "/* WORDLIST:BEGIN */"
END = "/* WORDLIST:END */"

# Standard dubeolsik mapping.
CHO = "r R s e E f a q Q t T d w W c z x v g".split()
JUNG = "k o i O j p u P h hk ho hl y n nj np nl b m ml l".split()
JONG = [""] + ("r R rt s sw sg e f fr fa fq ft fx fv fg a q qt t T d w c z x v g").split()


def is_hangul(word):
    return all(0xAC00 <= ord(c) <= 0xD7A3 for c in word)


def keys(word):
    out = []
    for ch in word:
        c = ord(ch) - 0xAC00
        out.append(CHO[c // 588] + JUNG[(c % 588) // 28] + JONG[c % 28])
    return "".join(out)


def needs_shift(word):
    return bool(set(keys(word)) & SHIFT_KEYS)


def feats(node):
    f = node.get("feat", [])
    return [f] if isinstance(f, dict) else f


def written_form(entry):
    lemma = entry.get("Lemma", [])
    for lem in [lemma] if isinstance(lemma, dict) else lemma:
        for f in feats(lem):
            if f.get("att") == "writtenForm":
                return f.get("val", "")
    return ""


def load_krdict(path):
    """Return {word: best grade index} for single-word Hangul nouns, 2-4 syllables."""
    grades = {}
    with zipfile.ZipFile(path) as z:
        for info in sorted(z.infolist(), key=lambda i: i.filename):
            if not info.filename.endswith(".json"):
                continue
            data = json.loads(z.read(info))
            for entry in data["LexicalResource"]["Lexicon"]["LexicalEntry"]:
                attrs = {f.get("att"): f.get("val") for f in feats(entry)}
                if attrs.get("partOfSpeech") != "명사" or attrs.get("lexicalUnit") != "단어":
                    continue
                word = written_form(entry)
                if not (2 <= len(word) <= 4 and is_hangul(word)):
                    continue
                g = GRADES.get(attrs.get("vocabularyLevel"), 3)
                if word not in grades or g < grades[word]:
                    grades[word] = g
            del data
    return grades


def load_freq(path):
    """Return {word: summed noun frequency} from 단어_빈도색인.txt."""
    freq = defaultdict(int)
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            try:
                name = info.filename.encode("cp437").decode("cp949")
            except UnicodeError:
                name = info.filename
            if name != "단어_빈도색인.txt":
                continue
            text = z.read(info).decode("cp949", errors="replace")
            for line in text.splitlines()[1:]:
                p = line.split("\t")
                if len(p) < 5 or p[3].strip() != "명":
                    continue
                word = re.sub(r"\d+$", "", p[1].strip())
                try:
                    n = int(p[4].replace(",", "").strip())
                except ValueError:
                    continue
                freq[word] += n
            return freq
    raise SystemExit("단어_빈도색인.txt not found in " + str(path))


def load_exclude(path):
    words = set()
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            words.add(line)
    return words


def dedupe_by_keys(words, rank):
    """Keep one word per keystroke string. rank(word) -> sort key, lowest wins."""
    best = {}
    dropped = 0
    for w in sorted(words, key=lambda w: (rank(w), w)):
        k = keys(w)
        if k in best:
            dropped += 1
        else:
            best[k] = w
    return set(best.values()), dropped


def collision_stats(words):
    """2-word no-separator collisions: a+b == c+d for different pairs."""
    ks = sorted(set(keys(w) for w in words))
    s = set(ks)
    n = len(ks)
    by_prefix = defaultdict(list)
    for k in ks:
        for i in range(1, len(k)):
            by_prefix[k[:i]].append(k)
    groups = defaultdict(set)
    for c in ks:
        for i in range(1, len(c)):
            a = c[:i]
            if a not in s:
                continue
            r = c[i:]
            for b in by_prefix.get(r, []):
                d = b[len(r):]
                if d in s:
                    groups[a + b].add((a, b))
                    groups[a + b].add((c, d))
    seqs = sum(len(g) for g in groups.values())
    loss = sum(len(g) / n ** 2 * math.log2(len(g)) for g in groups.values())
    return n, seqs / n ** 2, loss


def build(krdict, freq, exclude, advanced_count=ADVANCED_COUNT):
    stats = {}
    grades = load_krdict(krdict) if isinstance(krdict, (str, Path)) else krdict
    stats["nouns_2to4"] = {g: sum(1 for v in grades.values() if v == g) for g in range(4)}

    stats["exclude_unmatched"] = sorted(w for w in exclude if grades.get(w, 3) > 2)
    base = {w for w, g in grades.items() if g <= 1}
    stats["base_before_exclude"] = len(base)
    excluded = base & exclude
    base -= exclude
    stats["excluded_in_base"] = len(excluded)
    stats["base_dedupe_input"] = len(base)
    base, dup_base = dedupe_by_keys(base, lambda w: (grades[w], -freq.get(w, 0)))
    stats["keystroke_dups_base"] = dup_base
    stats["base"] = len(base)

    noshift = {w for w in base if not needs_shift(w)}
    shifted = base - noshift
    stats["base_noshift"] = len(noshift)
    stats["base_shift"] = len(shifted)

    used_keys = {keys(w) for w in base}
    adv = [w for w, g in grades.items() if g == 2 and not needs_shift(w)]
    stats["advanced_noshift_candidates"] = len(adv)
    stats["advanced_excluded"] = sum(1 for w in adv if w in exclude)
    adv = [w for w in adv if w not in exclude]
    adv.sort(key=lambda w: (-freq.get(w, 0), w))
    added = []
    dup_adv = 0
    for w in adv:
        if len(added) >= advanced_count:
            break
        k = keys(w)
        if k in used_keys:
            dup_adv += 1
            continue
        used_keys.add(k)
        added.append(w)
    stats["keystroke_dups_advanced"] = dup_adv
    if len(added) != advanced_count:
        raise SystemExit("only %d of %d requested 고급 words available"
                         % (len(added), advanced_count))
    stats["advanced_added"] = len(added)
    stats["advanced_added_min_freq"] = freq.get(added[-1], 0) if added else None
    stats["advanced_added_zero_freq"] = sum(1 for w in added if freq.get(w, 0) == 0)
    free = sorted(noshift | set(added))
    shifted = sorted(shifted)
    return free, shifted, added, stats


def inject(html_path, free, shifted):
    text = Path(html_path).read_text(encoding="utf-8")
    b, e = text.find(BEGIN), text.find(END)
    if b < 0 or e < b:
        raise SystemExit("markers not found in " + str(html_path))
    block = (BEGIN + "\n"
             "const WORDS_FREE = \"" + " ".join(free) + "\";\n"
             "const WORDS_SHIFT = \"" + " ".join(shifted) + "\";\n" + END)
    Path(html_path).write_text(text[:b] + block + text[e + len(END):], encoding="utf-8")


def main():
    root = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("krdict", help="한국어기초사전 JSON ZIP")
    ap.add_argument("freq", help="2002 빈도 조사 ZIP")
    ap.add_argument("--html", default=str(root.parent / "index.html"))
    ap.add_argument("--exclude", default=str(root / "exclude.txt"))
    ap.add_argument("--advanced-count", type=int, default=ADVANCED_COUNT,
                    help="number of top-frequency 고급 Shift-free nouns to add (default %(default)s)")
    ap.add_argument("--dry-run", action="store_true", help="print statistics only")
    args = ap.parse_args()

    exclude = load_exclude(args.exclude)
    freq = load_freq(args.freq)
    free, shifted, added, st = build(args.krdict, freq, exclude, args.advanced_count)

    allw = free + shifted
    print("nouns 2-4 syllables by grade (unique): 초급 %d, 중급 %d, 고급 %d, 없음 %d"
          % tuple(st["nouns_2to4"][g] for g in range(4)))
    print("초급+중급 candidates: %d (excluded %d, keystroke duplicates removed %d) -> %d"
          % (st["base_before_exclude"], st["excluded_in_base"],
             st["keystroke_dups_base"], st["base"]))
    print("  Shift-free %d, Shift-requiring %d" % (st["base_noshift"], st["base_shift"]))
    print("고급 Shift-free candidates: %d (excluded %d)"
          % (st["advanced_noshift_candidates"], st["advanced_excluded"]))
    print("고급 added: %d (keystroke duplicates skipped %d, lowest frequency %s, zero-frequency %d)"
          % (st["advanced_added"], st["keystroke_dups_advanced"],
             st["advanced_added_min_freq"], st["advanced_added_zero_freq"]))
    print("exclude.txt entries: %d, not a 초급/중급/고급 noun: %s"
          % (len(exclude), " ".join(st["exclude_unmatched"]) or "-"))
    print("FINAL total %d, Shift-free %d, Shift-requiring %d, bits/word %.3f (full pool), %.3f (Shift-free)"
          % (len(allw), len(free), len(shifted), math.log2(len(allw)), math.log2(len(free))))
    dup = len(allw) - len({keys(w) for w in allw})
    print("keystroke duplicates in final pool: %d" % dup)
    for label, pool in (("Shift-free pool", free), ("full pool", allw)):
        n, frac, loss = collision_stats(pool)
        print("2-word no-separator collisions, %s (N=%d): fraction %.5f%%, "
              "bits lost per boundary %.6f" % (label, n, frac * 100, loss))
    if args.dry_run:
        print("dry run: %s not modified" % args.html)
    else:
        inject(args.html, free, shifted)
        print("injected into %s" % args.html)
    return free, shifted, added


if __name__ == "__main__":
    main()
