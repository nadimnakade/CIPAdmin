# Mulish font supplements

These unmodified static TrueType fonts are from the official
[googlefonts/mulish repository](https://github.com/googlefonts/mulish), pinned to
commit `5503f7a18ce79870148b9f9cb8e592ac44c044c3`, directory `fonts/ttf/`.
They are licensed under SIL OFL 1.1; see `OFL.txt`. The distribution also carries
the license at `public/licenses/Mulish-OFL.txt`.

Only Regular, SemiBold, Bold, Black and their italic variants are bundled.
The application loads a matching face from its own assets when a PDF font
subset lacks newly typed characters. No document or text is sent to a font
service. A matching PostScript name is validated before use.

Original embedded glyphs always take precedence. A source PDF can contain a
different revision of Mulish; newly supplied glyphs therefore cannot be claimed
to have byte-identical outlines to characters absent from that PDF. The static
Black face has 600-unit digit advances at 1000 units per em, matching the tested
source's digit advances (except a source-rounded 601-unit `2`). Source widths
and outlines for existing characters are never replaced with the supplement.

## General fallback faces

The Noto Sans, Noto Sans Symbols, Noto Sans Symbols 2, Arabic,
Devanagari, Bengali, Tamil and Telugu static TrueType faces are from
[notofonts/notofonts.github.io](https://github.com/notofonts/notofonts.github.io),
pinned to commit `fbe71b8489db71939ab646f91dd3fb6e8d9cdc82`,
`fonts/<family>/unhinted/ttf/`. They are licensed under SIL OFL 1.1;
the distribution carries `Noto-OFL.txt`. The editor loads these assets
locally only for characters absent from the PDF's original font and any
matching Mulish supplement. Fallbacks are not claimed to reproduce an
unavailable original font or all Unicode scripts/emoji.
