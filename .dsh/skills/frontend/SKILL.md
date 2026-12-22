---
name: frontend
description: 前端工程规范：样式库优先与 design token、TypeScript 严格模式、组件职责、统一请求封装、页面状态、状态管理、安全、构建与可访问性。前端任务、新增页面/组件或调整样式时加载。
---

# Frontend Engineering Specification

> Key words MUST / MUST NOT / SHOULD / MAY follow RFC 2119. The style library and its tokens are project facts:
> record them in `.ai/project.md` §2.

## 0. Style system first (统一性优先)

1. **A style library is mandatory.** Every frontend project MUST name one style basis in `.ai/project.md`: a
   component library (Ant Design / Element Plus / shadcn/ui / MUI …), a Tailwind preset, or an in-repo token +
   component system. "Plain CSS per page" is not an accepted answer for a multi-page product.
2. **Read the library before writing styles.** Before a new page or component, locate the existing tokens
   (color, spacing, radius, typography, shadow, breakpoint, z-index) and the nearest existing component. Reuse
   them; do not invent a parallel scale.
3. **No raw values in feature code.** Colors, font sizes, spacing, radii and shadows MUST come from tokens /
   theme variables / library props — not `#3b82f6`, `padding: 13px`, `font-size: 15px`. One-off values are how
   the product drifts page by page.
4. **Missing style = extend the library, not the page.** If the library lacks a variant, first compose existing
   primitives; if a new token/variant is genuinely needed, add it to the theme/component layer **once** and
   record the decision (⚠️ DECISION GATE when it changes the shared look). Never patch a single screen locally.
5. **Composition over duplication.** New screens assemble existing components; a new shared component MUST have
   explicit props, states and usage constraints, and MUST be added to the component index (if the project has one).
6. **Theme and states are systematic.** Dark mode, density, responsive breakpoints, focus/hover/disabled/loading/
   empty/error states use the same tokens and patterns across pages. State colors are semantic (`success`,
   `warning`, `danger`), never ad-hoc hex.
7. **Verify visually and mechanically.** Run the project's lint/style check (Stylelint/ESLint/Tailwind config) and
   a visual check of the changed pages at the project's supported breakpoints. A style change with no check is
   "not verified".
8. **Accessibility is part of the style basis**: contrast, focus visibility, hit-target size and semantic roles
   come from the library defaults; deviations are called out, not silently introduced.

## 1. Engineering rules

- Prefer TypeScript with strict type checking enabled.
- Components MUST have clear responsibilities; MUST NOT cram page, requests, state management, and complex business
  rules into one component.
- Organize pages, components, APIs, type definitions, and state management by business module.
- Wrap API requests uniformly: error handling, credential management, timeout, and cancellation.
- Pages MUST handle loading, empty, error, unauthorized, and duplicate-submit states.
- Forms validate on the frontend, but the server remains authoritative.
- Choose state management by complexity; MUST NOT push all local state into a global store.
- Shared components MUST have clear inputs, outputs, and usage constraints.
- MUST NOT hard-code production API addresses, keys, or environment config; secrets never enter the client bundle
  (see the `config-secrets` skill).
- Production build, test, lint, and dependency locking MUST be part of the project flow.
- Evaluate XSS, CSRF, sensitive-data storage, and unsafe HTML rendering risks.
- Attend to accessibility, responsive layout, performance, and browser compatibility.
- Changing a shared component, a token or global state requires assessing impact on other pages.
- MUST NOT hide problems by turning off TypeScript checks, ESLint rules, or tests.
