# plain-words

`plain-error.ts` is a byte copy of the Ops Portal's `src/lib/plain-error.ts`: the one place that turns an error into a plain
sentence for a person (no code, no server's raw text, no tech word). The older Lovable apps (HR, the old Calendar, DERM, Stamp
Studio, the Client App, the Apps Hub, the Field Portal, DUMP, and Admin Review since 2026-12-28) download it from here byte for byte (Fred, 2026-12-17: "the error
messages can't be tech messages, make it simpler for the people who aren't tech savvy", then "Both, in every older app").
Change it in the Ops Portal first, then copy it here, then in each app.
