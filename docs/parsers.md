# Parser dispatcher architecture

How a raw upload becomes a structured fiscal document.

## The problem with "convert to one schema first"

The naive approach to handling multiple fiscal-document formats is:

```
input XML → [normalizer that converts everything to format X] → parser for X
```

This was the original architecture. It looked clean, but it had a fatal
flaw: if format X is **less rich** than the input format, the normalizer
silently drops information.

The Brazilian NFe SEFAZ schema (federal NFe for goods) doesn't have tags
for service-tax retentions like `ValorPis`, `ValorCofins`, `ValorCsll`,
`ValorIr`, `ValorIss`. Those are NFSe-only (service invoices). When the
normalizer was given an NFSe and asked to convert it to NFe SEFAZ, it
just... dropped those tags. The downstream parser then dutifully reported
"no retentions found" — which was technically true after the lossy
conversion, but wrong about the original document.

The fix was to flip the architecture: **detect the format first, then use
a parser that understands the original format natively**.

## The new flow

```
input ─► detect format ─► dispatch to specialized parser ─► canonical output
```

```js
function parseFiscalDocument(input) {
  const xml = decodeXmlBuffer(input);          // handles UTF-8 + UTF-16
  const format = detectFormat(xml);             // peek at root element

  switch (format) {
    case "nfe_sefaz":     return parseNfeSefaz(xml);
    case "abrasf":        return parseAbrasf(xml);
    case "prefsp":        return parsePrefSp(xml);
    case "pinhais":       return parsePinhais(xml);
    case "erp_layout":    return /* not a fiscal doc — skip */;
    case "unknown":       return /* canonical doc with format=unknown */;
    case "empty":         return /* canonical doc with warnings */;
  }
}
```

`detectFormat` is a chain of `RegExp.test` calls that look for the
signature root element of each format:

- `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe">` → NFe SEFAZ
- `<CompNfse xmlns="http://www.abrasf.org.br/nfse.xsd">` → ABRASF
- `<CPFCNPJPrestador>` or `<RetornoConsulta>` → São Paulo capital
- `<nfse>` (lowercase) with `<cpfcnpj>` → Pinhais-style

The order matters: ABRASF detection has to come **before** PrefSP,
because PrefSP variants sometimes wrap an ABRASF-shaped body.

## The canonical contract

Every parser, regardless of input format, returns the same shape:

```js
{
  tipo: "NFSE" | "NFE" | "UNKNOWN",
  formatoOrigem: "abrasf_1_00" | "nfe_sefaz" | "prefsp" | "pinhais" | "unknown",
  numeroDocumento: "12345",
  prestadorCnpj: "11222333000181",
  prestadorRazaoSocial: "EMPRESA EXEMPLO LTDA",
  dataEmissao: "2026-03-16",
  valorNominal: 10000.00,        // gross
  valorLiquido: 9385.00,         // net (after retentions)
  valorRetidoTotal: 615.00,
  issRetido: false,
  retencoes: [
    {
      impostoCodigo: "PIS",
      impostoNome: "PIS",
      valor: 65.00,
      aliquota: 0.65,            // percentage as decimal: 0.65 means 0.65%
      baseCalculo: 10000.00,
      evidencia: "<ValorPis>65.00</ValorPis>",  // exact source snippet
      origem: "xml_estruturado", // provenance: how this retention was found
    },
    /* ... */
  ],
  _auditoria: {
    parser: "abrasf",
    warnings: ["retention IRRF was inferred from text, not structured tag"],
    fontes: ["xml_body"],
  },
  _rawText: /* original input, for AI fallback or manual review */,
}
```

This contract is **stable**: parsers can change internally, downstream
code (queue handlers, ERP payload builder, audit, export) only sees the
canonical shape.

## Provenance scoring

Sometimes the same retention is reported by multiple sources:

- The structured XML tag (`<ValorPis>65.00</ValorPis>`).
- A text scan of the discrimination field ("PIS retido R$ 65,00").
- An AI fallback that re-read the document.

`utils/retencoes.js` deduplicates these by `(impostoNome, base)` and picks
the highest-scoring one. Score order:

```
xml_estruturado     = 3.0   (structured tag, highest trust)
pdf_fiscal_explicito = 3.0  (explicit fiscal field in a PDF)
texto_matematico    = 2.5   (text where the math checks out)
texto               = 2.0   (text without math verification)
inferencia_percentual_manual = 1.0  (heuristic guess)
ia_llm              = 0.5   (AI fallback, lowest trust)
```

The `+ 0.1` bonus for having a non-empty `evidencia` field is what makes
"two text-only matches with one having evidence" prefer the one with
evidence.

## Failure modes the parsers handle

Each parser is built to **never throw**. If something goes wrong, it
returns a canonical doc with a warning in `_auditoria.warnings` and lets
the dispatcher decide what to do.

Examples of input the parsers handle without crashing:

- Empty input.
- Truncated XML (`<a><b></c`).
- Wrong encoding (UTF-16 with BOM).
- Valid XML but wrong namespace.
- Valid namespace but missing required elements.
- Numbers with locale-specific separators (`1.234,56` vs `1,234.56`).
- Dates in `2026-03-16`, `16/03/2026`, `2026-03-16T10:30:00-03:00`.
- CNPJs with or without mask.

The robustness tests in `tests/parsers.test.js` verify this with a
deliberately broken-input array (`["", "<", "<broken", "{json:true}"]`).

## Adding support for a new format

1. Create `lib/parsers/<newFormat>.js` exporting `is<NewFormat>(xml)` and
   `parse<NewFormat>(xml)`.
2. Add it to the dispatch chain in `lib/parsers/index.js`.
3. Add a synthetic fixture in `tests/fixtures/` and a parsing assertion
   in `tests/parsers.test.js`.
4. The canonical output stays the same — downstream code is untouched.

That's the whole extension story. No schema migrations, no refactor of
the queue or the ERP client. The dispatcher is the only place that
knows about formats.
