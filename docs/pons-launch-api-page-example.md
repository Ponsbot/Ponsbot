# Pons Launch API: saved website example

Source: <https://ponsfamily.com/profile/api-keys>, observed 2026-12-26.
This is the example shown by Pons, with a placeholder instead of any real API key.
It is reference material only; it has **not** been executed.

## Shell example from the page

```sh
# Your token: its name, symbol and logo.png
printf '{"name":"%s","symbol":"%s","image_base64":"%s"}' \
  '<your token name>' '<SYMBOL>' \
  "$(base64 < logo.png | tr -d '\n')" > launch.json

# Launch it
curl https://launchapi.ponsfamily.com/v1/launches \
  -H "Authorization: Bearer <your API key>" \
  -H "Content-Type: application/json" \
  --data-binary @launch.json
```

This is POSIX shell syntax, not a PowerShell script. The page's `printf` example
does not JSON-escape arbitrary names or symbols; production code must use a JSON
serializer. Never commit or share a populated key or a request containing it.

## Observed page notes

- Name: up to 32 characters; symbol: up to 10 characters.
- Image: PNG, JPEG, or WebP, up to 5 MB.
- Optional settings listed: pairing asset (ETH by default, USDG and stock tokens),
  creator tax up to 10%, buyback, and social links.
- Pons pays launch gas and its launch fee. Creator fees go to the key's wallet.
- One key per wallet. Key management unlocks in the browser for 24 hours and can
  be locked sooner. This browser was locked again after encrypted capture.

These are observed website statements, not a substitute for current API schema,
on-chain validation, quotas, or a supported enrollment API.

## First assisted enrollment

On 2026-12-26 one unfunded reserve wallet completed normal Pons sign-in, profile
setup, key-management authorization, and key creation in Microsoft Edge. The
operator verified `key_captured` and an encrypted local record, then locked browser
key access. No manual Cloudflare challenge appeared in that attempt.

The key-management signature explicitly accepted Pons terms dated `2026-10-07`;
the user approved that version at action time. The separate website legal-accept
flow used `2026-07-16-v1`. Do not silently treat those version labels as identical.

No token was launched. This enrollment does not enable production wallet
assignment, production API launching, or batch approval by Pons.

A subsequent read-only `GET /v1/account/limits` could not verify API access: local
web protection returned HTTP 403, category `malicious_url`, `URL:Blacklist`, for
`launchapi.ponsfamily.com`. This is a security-layer block, not evidence that the
key was rejected by Pons. No bypass or security-setting change was attempted.

After the user resolved the blacklist, the read-only check returned HTTP 200 and
the response wallet matched the enrolled reserve address. Reported limits were
20 launches per wallet per day (0 used), 2 simultaneous open launches (0 open),
and 5 seconds between launches. The next-launch delay was 0 and gas was not above
the API cap. The key is verified for authenticated account reads, not live launch
execution; no launch or blockchain transaction was submitted.
