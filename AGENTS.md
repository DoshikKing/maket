# maket: project instructions

These instructions apply to the entire repository. User requirements take precedence over the bundled skills. Read the relevant skill before work and mention its use when first applying it in a session.

## Installed frontend skills

Skills are vendored in `.agents/skills/`, the project-wide Codex skill directory. Keep their companion references, scripts, assets, licenses and attribution with `SKILL.md`.

- **unslop** — [SKILL.md](.agents/skills/unslop/SKILL.md). Apply when reviewing or polishing existing screens, visual consistency, spacing, typography, colors and UI copy. Use the existing product identity; do not redesign unrelated screens.
- **Taste Skill / design-taste-frontend** — [SKILL.md](.agents/skills/design-taste-frontend/SKILL.md). Apply to new screens, UI design and substantial visual changes. Adapt its recommendations to a diagram editor and the existing Next.js application; its marketing-page examples are not requirements to introduce landing-page sections or effects into the workspace.
- **Modern Web Guidance** — [SKILL.md](.agents/skills/modern-web-guidance/SKILL.md). Consult before frontend HTML/CSS/client JavaScript changes, interactions, accessibility or performance work. Search for the specific capability, read the relevant guides, check browser support and provide fallbacks where needed. The upstream skill documents its search/retrieve CLI; the bundled `guides/` are also available locally when the CLI or network is unavailable.

Load only the applicable skills and referenced documents; do not read every guide or run a whole-repository design audit for a small change. Installation alone does not authorize a redesign, new runtime dependencies, external publication or deployment. Skill scripts and optional hooks are run only when relevant to the task, never automatically on application startup.

## Security audits after major releases

- **Cloudflare security-audit** — [SKILL.md](.agents/skills/security-audit/SKILL.md). Run its full audit workflow after every major release. This is a standing user instruction; do not ask for authorization again merely because a major release has completed.
- Treat a SemVer MAJOR increment as a major release. While maket is in `0.x`, also audit every MINOR increment (for example `0.1.x` → `0.2.0`) and any release with breaking changes to public APIs, stored formats or compatibility. Ordinary compatible patch releases do not trigger a full audit automatically.
- Audit the released commit/tag and record the exact source ref. Follow all six phases, including independent verification and the supplied validators. This is an agent workflow, not an unattended CI job or an application startup hook.
- Keep audit runs outside the repository at `/workspace/security-audits/maket/run-<N>` on this Cloud computer, with each agent's isolated scratch/artifact directories as required by the skill. Carry prior coverage and findings forward only after checking current source. Use another suitable external writable directory if this path is unavailable; never bypass the skill's isolation requirements.
- The full audit may delegate to independent agents as explicitly required by the skill. Run target-controlled checks only with its required sandbox controls; when a control or external fact cannot be verified, record the exact `needs_validation` blocker rather than claiming confirmation or complete coverage.
- Keep audit and remediation separate: the audit itself is read-only against application source. Apply confirmed fixes as a separate implementation stage within the authorized task, and verify those fixes. Preserve the skill's upstream files, license and recorded checksums.

## Product constraints

- Preserve the Apple-inspired interface already requested by the user, existing design tokens, light/dark themes and Lucide icons. Prefer quiet chrome and readable, compact diagram tooling; preserve the established brand when skill examples differ.
- Maintain accessibility, keyboard operation, visible focus and reduced-motion support. Do not apply animation or decoration at the expense of editor responsiveness.
- Check compatibility for both browser use and the bundled Electron runtime; do not assume every web user runs Chromium.
- Preserve the separation between the server edition and standalone/portable desktop. Agent skills are development resources, not application dependencies or shipped product assets.
- Do not silently alter third-party skill files. Upstream repositories, revisions and file hashes are recorded in `.agents/skills/sources.json`; preserve licenses and attribution on updates. See [installation notes](docs/agent-skills.md).

## Deferred editor tasks

When asked to recall the remaining plan, read [docs/editor-improvements.md](docs/editor-improvements.md). The only deferred item is multiline representation labels in properties. The draw.io coordinate fix and save hang fix are recorded as completed in that plan. Do not implement these merely because a skill recommends a broader cleanup.
