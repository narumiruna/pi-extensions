---
description: Capture a package README screenshot or audit screenshot coverage
argument-hint: "<package|all> [scenario]"
---
# Add a README screenshot

Target: ${1:-infer the package from the current request}
Scenario, if supplied: ${@:2}

1. Read `docs/readme-conventions.md`. Resolve the package name or path under `packages/`. If the target is unclear, ask which package to use.
   - For `all`, review `packages/*/README.md` without editing. Report screenshot coverage and propose one capture scenario for each package that needs one. Stop after the report; do not capture or upload images in this mode.
2. Read the package README and choose one representative task if no scenario is supplied. Capture the result that best shows what the package does. When practical, show the action and its result in one frame.
   - For a package with a UI, capture the actual screen or interaction.
   - For a CLI, tool, or library without a UI, run a documented command or a minimal public API example and capture its real output.
   - Use an isolated demo with fictional English text and data. Do not change real user settings. Before sharing, check that the PNG has no account names, home paths, hostnames, credentials, or unrelated session content.
   - If you cannot capture actual behavior, report the blocker. Do not use a mockup.
3. Keep the PNG out of Git. Upload it to the description of the public documentation PR for this change, not to an issue or a release. Use `gh pr create --attach` or `gh pr edit --attach` when supported. If a new PR needs a commit before upload, start with a useful README caption, open a draft, and then add the image. If upload is unavailable, ask for a public attachment URL instead of committing a broken link. For local-only work, report the PNG path and stop before uploading or pushing.
4. Embed the public attachment URL immediately below the README summary and before Features. Write concise English alt text that describes what the screenshot shows. Use the GitHub attachment URL, not a temporary signed download URL or a local path.
5. Verify that the attachment returns the intended PNG without authentication, that the image renders before Features, and that only the intended documentation changes are in the diff. Run the repository-required checks. Push the final README change and leave the PR open for review; do not merge or release. Report the PR URL, the verified image placement, and the check results.
