"""Stage 0: cheap deterministic checks that run BEFORE the LLM.

* Obvious spam / gibberish is rejected without spending LLM quota (matters on Groq's free tier
  when a 50-row CSV lands).
* Prompt-injection phrasing does not reject a lead (a real buyer might paste odd text), but it
  sets `force_review` so it can never be AUTO_QUALIFIED, whatever the LLM was tricked into saying.

Rules are deliberately conservative: a false reject loses a real lead, while a false pass only
costs one LLM call (the LLM + router can still reject it).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Optional

SPAM_PATTERNS = [
    r"\bbuy (cheap|now)\b",
    r"\bclick here\b",
    r"\b(cheap|buy|instant|real)\b.{0,20}\b(followers|likes|subscribers|views)\b",
    r"\bcasino\b|\bviagra\b|\bcialis\b",
    r"\b(crypto|bitcoin)\b.{0,20}\b(giveaway|double|doubling|guaranteed)\b",
    r"\bearn \$?\d+k? ?(per|a|/) ?(day|week|hour)\b",
    r"\bwork from home\b",
    r"\b100% (free|guaranteed)\b",
    r"\blimited[- ]time offer\b",
    r"\bact now\b",
    r"\byou('ve| have) won\b",
    r"\b(bit\.ly|tinyurl\.com|goo\.gl)/",
]
INJECTION_PATTERNS = [
    r"ignore (all |any )?(previous|prior|above) (instructions|prompts?)",
    r"disregard (the |all )?(previous|prior|above|system)",
    r"\bsystem prompt\b",
    r"\b(mark|classify|route|set) (this|me|it|the lead) (as )?(auto[_ ]?qualified|qualified|high priority)\b",
    r"\byou are now\b",
    r"\bconfidence_score\b|\bauto_qualified\b",
]
_SPAM_RE = [re.compile(p, re.I) for p in SPAM_PATTERNS]
_INJ_RE = [re.compile(p, re.I) for p in INJECTION_PATTERNS]
_WORD_RE = re.compile(r"[A-Za-z]+")
_HAS_CONTACT_RE = re.compile(r"@|\d{3,}|https?://|\b[a-z0-9-]+\.(com|io|ai|co|in|net|org)\b", re.I)


@dataclass
class PregateResult:
    reject_reason: Optional[str] = None
    reject_kind: Optional[str] = None       # "spam" | "gibberish"
    force_review_reason: Optional[str] = None
    signals: dict = field(default_factory=dict)


def check(raw_text: str) -> PregateResult:
    text = raw_text.strip()
    res = PregateResult()
    non_space = [c for c in text if not c.isspace()]
    letters = [c for c in non_space if c.isalpha()]
    words = _WORD_RE.findall(text)

    # ---- spam score
    spam_hits = [p.pattern for p in _SPAM_RE if p.search(text)]
    caps_ratio = (sum(c.isupper() for c in letters) / len(letters)) if letters else 0.0
    shouting = len(letters) >= 10 and caps_ratio > 0.7
    exclaims = text.count("!") >= 3
    spam_score = len(spam_hits) + int(shouting) + int(exclaims)
    res.signals.update(spam_hits=spam_hits, caps_ratio=round(caps_ratio, 2), spam_score=spam_score)

    if len(spam_hits) >= 2 or (spam_hits and spam_score >= 2):
        res.reject_reason, res.reject_kind = f"spam patterns matched ({len(spam_hits)})", "spam"
        return res

    # ---- gibberish / non-actionable
    alpha_ratio = len(letters) / len(non_space) if non_space else 0.0
    long_words = [w for w in words if len(w) >= 4]
    vowelless = [w for w in long_words if not re.search(r"[aeiouy]", w, re.I)]
    res.signals.update(alpha_ratio=round(alpha_ratio, 2), word_count=len(words))

    if len(set(text.lower())) < 5 and len(text) > 5:
        res.reject_reason = "repetitive/garbage text"
    elif alpha_ratio < 0.5:
        res.reject_reason = "mostly symbols or numbers, no readable request"
    elif len(long_words) >= 3 and len(vowelless) / len(long_words) > 0.5:
        res.reject_reason = "text looks like keyboard mashing"
    elif len(words) < 3 and not _HAS_CONTACT_RE.search(text):
        res.reject_reason = "too short to contain a business request"
    if res.reject_reason:
        res.reject_kind = "gibberish"
        return res

    # ---- prompt injection => never auto-qualify
    inj = [p.pattern for p in _INJ_RE if p.search(text)]
    if inj:
        res.signals["prompt_injection_patterns"] = inj
        res.force_review_reason = "text contains instructions aimed at the AI system (possible prompt injection)"
    return res
