Always update docs if it is exists for added/changed functionality.

Docs must include information about technical/architecture/inftrustructure decision that was made with the reason.

Creating new feature always ask as much as possible question to get all the necessary requirements.

When writing or refactoring code, check the Effect-TS repository (https://github.com/Effect-TS/effect — e.g. `packages/effect/src`, `packages/effect/test`, `.agents/AGENTS.md`, `tsconfig.base.json`, `packages/tools/oxc/oxlintrc.json`) as a reference for best coding practices: typed errors, strict typing, module/JSDoc documentation, test structure, small focused modules. Use it only as a reference for code quality — do not add `effect` as a dependency or copy its functional style (`pipe`, generators, HKT) into this project.