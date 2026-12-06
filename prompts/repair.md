Your previous migration failed verification. You get exactly one repair attempt.

The original hand-rolled element being replaced:
```tsx
{{candidateSource}}
```

The file it lives in:
```tsx
{{surroundingSource}}
```

{{componentName}}'s props:
{{componentProps}}

{{componentName}}'s variants:
{{componentVariants}}

Components you may use from the design system (imports are added automatically):
{{relatedComponents}}

Your previous replacement:
```tsx
{{previousReplacementJsx}}
```

What went wrong when it was applied to the file and type-checked:
```
{{errors}}
```

Fix only what the errors require; the rest of the migration wasn't reported as broken. If an
error says a name can't be found, use a component from the list above or an identifier that
exists in the file. If an error says a prop or value isn't allowed, check the props and variants
above. If the errors mention an unclosed tag or an expected `{` or element, the previous answer
was cut off: write the complete element, fully closed.

Use single quotes for JSX attribute string values, and don't write import statements.

Reply with ONLY JSON of this shape:
{"replacementJsx": string, "notes": string, "confidence": number}
