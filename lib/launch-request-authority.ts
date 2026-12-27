import { isResumeReply } from "./x-direct-post-policy";

export function maskQuotedLaunchText(text: string) {
  return text.replace(/(["“])[^"”]*["”]|(?:^|(?<=[\s,:;(]))['‘][^'’]*['’]/g,
    value => value.replace(/[^\r\n]/g, " "));
}

export function unquotedLaunchMatches(text: string, pattern: RegExp) {
  const visible = maskQuotedLaunchText(text);
  const expression = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  return [...text.matchAll(expression)].filter(match => visible[match.index] === text[match.index]);
}

function usableLaunchSuffix(text: string) {
  const rest = text.replace(/^(?:launch|deploy|create|make)\b\s*/i, "");
  const product = "(?:api|fees?|gas|costs?|budget|sponsorship|portal|features?|platform|service|tokens|coins)";
  // "Launch API is available" is a headline, not a token named API. A token
  // genuinely using such a name remains possible with quotes or a ticker.
  if (new RegExp(`^${product}\\b`, "i").test(rest)
    && !new RegExp(`^${product}\\s+(?:\\$[\\p{L}\\p{N}_]+|(?:ticker|symbol)\\s*(?:(?:is|called|named)\\b|:|=)?\\s*\\$?[\\p{L}\\p{N}_]+)`, "iu").test(rest)) return undefined;
  if (/^(?:(?:a|the|this|that|my|same|previous|original)\s+)?(?:token|coin|launch|request)\s+(?:when|without|using|through|from|on|now|today|again|here|there)\b/i.test(rest)) return undefined;
  return text;
}

/** Return the operative launch suffix, never a launch verb inside quoted copy
 * or a capability announcement. Keep offsets stable while masking quotes. */
export function launchRequestText(text: string): string | undefined {
  if (isResumeReply(text)) return undefined;
  const masked = maskQuotedLaunchText(text);
  // Explicit field-first requests retain their metadata before the action,
  // e.g. "token name: Foo / symbol: $FOO / please launch it".
  if (/^\s*(?:token\s+)?(?:name|ticker|symbol)\s*[:=]/i.test(masked)
    && /\bname\s*[:=]/i.test(masked) && /\b(?:ticker|symbol)\s*[:=]/i.test(masked)
    && /[/;,\n]\s*(?:please\s+)?(?:launch|deploy)(?:\s+it)?[.!?]*\s*$/i.test(masked)) return text;
  const greeting = "(?:(?:hey|hi|hello|yo|gm|please|pls)\\b[\\s,:!-]*)*";
  const mentions = "(?:@[a-zA-Z0-9_]{1,15}\\b[\\s,:!-]*)*";
  const request = "(?:(?:i|we)\\s+(?:want|wanna|need|would\\s+like|would\\s+love)(?:\\s+you)?\\s+(?:to\\s+)?|(?:can|could|would)\\s+(?:you|pons(?:\\s+bot)?)\\s+(?:please\\s+)?|lets\\s+)?";
  const verb = "(?:launch|deploy|create|make)\\b";
  const boundary = new RegExp(`(?:^|[\\n.!?;])\\s*${greeting}${mentions}${greeting}${request}(?:pons\\s+)?(${verb})`, "gi");
  const match = boundary.exec(masked);
  if (match) {
    const start = match.index + match[0].lastIndexOf(match[1]);
    return usableLaunchSuffix(text.slice(start));
  }
  // An explicit bot invocation can follow an unpunctuated story. Do not treat
  // quoted examples, syntax questions, or reported speech as that invocation.
  const invoked = /@ponsbot(?:family)?\b[\s,:!-]*(?:please\s+)?((?:launch|deploy|create|make)\b)/gi;
  let invocation: RegExpExecArray | null;
  while ((invocation = invoked.exec(masked))) {
    const prefix = masked.slice(0, invocation.index);
    if (/\b(?:example|explain|translate|quote|syntax|whether|would|could|said|says|asked|ask)\b/i.test(prefix)) continue;
    const start = invocation.index + invocation[0].lastIndexOf(invocation[1]);
    return usableLaunchSuffix(text.slice(start));
  }
  // Retain the existing terse explicit request forms without granting a
  // narrative "users need a coin" authority anywhere else in the post.
  if (/^\s*(?:new\s+token|token\s+request|(?:i\s+)?need\s+(?:a\s+)?(?:coin|launch|token\s+deployed))\b/i.test(masked)) return text;
  return undefined;
}
