# renderer/css — one stylesheet per feature

New CSS goes here, in its own file, **not** at the end of `renderer/styles.css`.

Every PR used to append its rules to the end of `styles.css`, so any two PRs in the merge queue
collided there and one was dropped as CONFLICTING (Dec 4: most of that day's queue drops). A file of
your own never collides.

## How

1. Create `renderer/css/<feature>.css` (lower-case, hyphens: `reminders-due.css`).
2. Link it in `renderer/index.html` inside the `features css` block, **in alphabetical order**:
   ```html
   <!-- features css: renderer/css/*.css, alphabetical (renderer/css/README.md) -->
   <link rel="stylesheet" href="css/reminders-due.css" />
   <!-- /features css -->
   ```
   Alphabetical, so two PRs collide only when their names sort next to each other.
3. If Bed Ready shows the feature too, link it in the same block in `renderer/bedready.html`.

The block sits right after `styles.css`, so these rules come in the same place in the cascade as
rules appended to `styles.css` did: after the base, before the themes, which can still override them.

`test/css-folder.test.js` enforces it: `styles.css` may not grow past its ceiling, every file here is
linked from `index.html`, and each block is sorted and right after `styles.css`. Editing a rule
already in `styles.css` is fine; moving one out to here is welcome.
