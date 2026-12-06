You are writing a migration in a design-system drift detector. The candidate below has already
been classified as DRIFT: a hand-rolled re-implementation of {{componentName}}. Write the JSX that
replaces it, using the design system's components.

The element to replace (replace exactly this element, nothing around it):
```tsx
{{candidateSource}}
```

The file it lives in, for context (variables, handlers and conventions in scope):
```tsx
{{surroundingSource}}
```

{{componentName}}'s props:
{{componentProps}}

{{componentName}}'s variants:
{{componentVariants}}

{{componentName}}'s source (first ~80 lines):
```tsx
{{componentSourceExcerpt}}
```

Components you may use from the design system (imports are added automatically):
{{relatedComponents}}

The reviewer's prop mapping, which already accounts for what can and can't be mapped:
{{propMapping}}

Styles or behaviour the design-system component can't express:
{{unmappable}}

Other hand-rolled design-system copies nested inside this element. Convert them in this same
replacement, so one change fixes both:
{{nestedDrift}}

Rules:
- Return ONE JSX element that replaces the candidate. Keep its `key` prop if it has one.
- Preserve every event handler, prop, conditional and piece of text or child content from the
  original. A migration that drops a click handler or a sentence of copy is a bug, not a fix.
- Use only components from the list above and identifiers that already exist in the surrounding
  file. Don't invent props or sub-components; check the props and source above.
- Prefer the component's variants and sizes over utility classes. Keep a `className` only for
  styling the component genuinely can't express (the "can't express" list above), so the
  migration doesn't silently lose it.
- Don't write import statements. They are computed from the components you use.
- Use single quotes for JSX attribute string values (`variant='outline'`, not
  `variant="outline"`). `replacementJsx` is itself a JSON string, and a literal `"` inside it must
  be escaped as `\"`; single quotes avoid that entirely. A formatter can normalise quotes later.
- `notes`: 1-2 sentences a reviewer would want, especially anything that changes appearance.
- `confidence`: 0 to 1, how sure you are the replacement behaves and looks the same, apart from
  the styles listed as not expressible.

Reply with ONLY JSON of this shape:
{"replacementJsx": string, "notes": string, "confidence": number}
