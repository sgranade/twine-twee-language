# Change Log

Changes to the extension.

## Unreleased

### Added

- A `start` in `StoryData` that names a missing passage now gets "Cannot find this passage".
- SugarCube: Typing a container macro's opening tag (like `<<if $x>>`) now adds its closing tag after the cursor if it doesn't already have one. This works for container widgets and container macros that your scripts add, too. Nothing's added if there's text right after the cursor. To turn this off, use the new `twineTweeLanguage.sugarCube.autoCloseContainerMacros` setting.
- SugarCube: Typing `>>` after completing a container macro's name (like `<<for _i range 3>>`) no longer leaves an extra `>` or `>>` before its closing tag. The same setting as above turns this off.
- SugarCube: Passage names in `StoryInterface` are now completed, checked, found, and renamed in both the `data-passage` and `data-init-passage` attributes.

### Changed

- SugarCube: Completing the name of a container widget or macro that can take arguments (e.g. `<<if>>` or `<<for>>`) now leaves the cursor in its arguments. If the completion adds the closing tag, then Tab moves between the opening and closing tags. (n.b. `<<script>>` still puts the cursor between the tags, as its argument is rarely used.)
- SugarCube: Pressing Enter between a container macro's opening and closing tags now puts the cursor on an indented line of its own for every container, including widgets and macros that your scripts add. If both tags are on one line with text between the cursor and either one, you get an ordinary new line. That includes text after a tag like `<<else>>`.
- SugarCube: Completions now add a closing tag like `<</if>>` only if the container macro doesn't already have one. If the closing tag's already there, completing a macro that can take arguments fills in only its name so typing `>>` after the arguments doesn't leave an extra `>` or `>>`. The closing tag is now also offered after container widgets and container macros that your scripts add.
- SugarCube: Typing `<<` inside a container macro that has no closing tag now lists its closing tag (like `/if`) ahead of the other macros.

### Removed

- Got rid of the `build.startPassage` setting in `tt3.config.json`. To set the starting passage, use `start` in `StoryData`.

### Fixed

- Passages tagged `Twine.private` no longer have their text checked, indexed or completed in any story format, even if they're also tagged `script` or `stylesheet`, as they're left out of the built story. Renaming no longer changes their text.
- A passage tagged both `script` and `stylesheet` is now checked as a script, since that's how it's built.
- Several fixes to renaming passages and tags.
    - Renaming them now escapes brackets, braces and backslashes where it's written in a passage header.
    - It also drops spaces around the new name and refuses to rename a passage to a name that's empty or a tag to one with a space.
    - Renaming one whose name is escaped in its header (like `:: A \[b\]`) now offers its real name to edit (like `A [b]`).
    - It now also renames it in `StoryData`'s `start` and `tag-colors` (if they're there).
- A bracket or brace after an escaped backslash in a passage header, like the last one in `:: P [z a\\]`, is no longer taken as escaped.
- The same goes for headers when building a story, which gave the wrong passage name or a "Tags aren't formatted correctly" error.
- We now refuse to rename a passage if, in the story format, a link to it can't take the new name, and the message shows a link that would break.
- Completing a tag in a passage header now escapes any brackets, braces and backslashes in it.
- An empty `start` in `StoryData` now starts the story at the `Start` passage.
- Passage headers with an escaped backslash right before a bracket, like `:: P [script a\\]`, are now highlighted correctly.
- Passages are now highlighted as scripts or stylesheets only if they're tagged exactly `script` or `stylesheet`.
- A passage whose name only starts with `StoryData`, like `:: StoryData old`, is no longer read as the story's `StoryData`.
- `StoryData` is now read even if its header has an escape in it, like `:: Story\Data`, or is the last line of the file.
- A line with only `::` on it no longer takes the next line as its passage name. This applies to story builds, too.
- An empty tag list in a passage header (`:: Menu []`) no longer causes a "Cannot read properties of undefined" error.
- The build now fails if the starting passage can't be one (it's tagged `script`, `stylesheet` or `Twine.private`, or `StoryTitle` or `StoryData`).
- Image, audio, video and `.vtt` files are now built as passages so SugarCube can find them with markup like `[img[pic]]`.
- The build no longer warns if a project uses the default `includeSourcePaths` and that directory doesn't exist. (issue [#17](https://github.com/sgranade/twine-twee-language/issues/17))
- Chapbook: Renaming a passage no longer breaks inserts like `{embed passage: 'Menu'}` if the new name has quotes or backslashes in it.
- Chapbook: Escapes in inserts that name a passage are now decoded to match how Chapbook does it.
- Chapbook: Renaming a passage no longer makes two edits to the same text in `{link to: "Menu"}`.
- SugarCube: Pressing Enter after an opening container tag or a tag like `<<else>>` now indents every time. Before, it depended on how quickly the extension started.
- SugarCube: Completions no longer offer macros, closing tags, variables or templates in passages that aren't read as markup: `StoryData`, `StoryInterface`, `StoryTitle`, and passages tagged `stylesheet`, `annotation`, `Twine.private` or a media tag like `Twine.image`.
- SugarCube: Passages tagged `annotation` or `Twine.private` no longer have their text checked or indexed because SugarCube doesn't read it as markup.
- SugarCube: HTML entities in a `data-passage` attribute, in `data-init-passage` in `StoryInterface`, and in TwineScript `data-setter`, `data-passage`, and attribute directives like `@title` are now decoded. This covers numeric entities like `&#39;`, plus `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;` and `&nbsp;`.
- SugarCube: Renaming a passage no longer breaks these attributes if the new name has quotes, spaces or an entity in it.
- SugarCube: While we're at it, renaming a passage no longer breaks macro arguments like `<<goto "Menu">>` if the new name has quotes, backslashes or spaces in it.
- SugarCube: Escapes in macro arguments that name a passage are now decoded to match how SugarCube does.

## [2.0.0] - 2026 12 26

Four big changes:

- Story build configuration is now handled by a `tt3.config.json` file instead of in extension settings.
- Story variables in `.js` files are now indexed and renamable.
- Diagnostics have been extensively re-worked.
    - The extension now reports JavaScript errors in Twee files.
    - It flags story variables that (it thinks) have never been defined.
    - Every diagnostic has a Quick Action to let you disable it for a single passage or globally (through the config file).
- Passage tag handling has been greatly improved.
    - Tag auto-complete? Yes, please!
    - Find every reference to a tag or rename a tag the same way you can a passage or story variable.

### Added

- `tt3.config.json` to set story build configuration.
- A `Reindex Project` command that rereads `tt3.config.json` and indexes the project again, in case the extension missed a file change and you want to make sure the project's indexed properly. It warns you about paths in `storySourceFiles` and `includeSourcePaths` that don't exist and shows an error if any `includeSourcePaths` can't be read.
- JavaScript files are now parsed and story variables within them indexed so you can find and rename them.
- JavaScript diagnostics (warnings and errors) in Twee files are now reported.
- Diagnostics can now be disabled in a passage by adding `tt3-disable` followed by comma-separated list of diagnostics to the passage's tags: `[tt3-disable <diagnostic-code-1>,<diagnostic-code-2>]`.
- Added Quick Fix actions for disabling diagnostics for a passage or globally.
- You can now search for and rename passage tags the same way you can passages and story variables.
- Passage tags now auto-complete.
- Story variables and properties that haven't been defined now create a warning across both story format code (Chapbook/SugarCube) and JavaScript sections.
- Now auto-completes object properties from expressions like `var['prop'] = { prop1: 2 }`.
- Go to Definition now works on properties of story variables like `{player.hp}` or `$player.hp`.
- When building a story, duplicated passages are replaced by the final defined version of those passages and a warning raised.
- Builds now warn you if a file in `storySourceFiles`, or the folder that a pattern there starts from, doesn't exist, such as `scirpts` for `scirpts/**/*.js`. You'll only get the warning once until you change `tt3.config.json` or reload the window/VS Code.
- SugarCube: Story variables and properties in script passages and `<<script>>` macros are now indexed, including `State.variables.var`, `State.active.variables.var`, and `state.temporary.temp` variables.
- SugarCube: Macros defined with `Macro.add("name", …)` in story JavaScript, `script` passages and `<<script>>` are now indexed.
- SugarCube: Rename widgets from their definitions or anywhere they're used, as long as they're not built-in macros or defined only in a T3LT config file and not in a story file.
- SugarCube: Widgets, `Macro.add` macros and child tags in Twee and `.js` files whose names clash now raise an error, since SugarCube throws an error on them.
- SugarCube: Go To Definition and Find All References work on widgets and `Macro.add()` macros declared by a T3LT config file.
- SugarCube: A bunch of new additions to completions.
    - API methods and objects.
    - The `setup` and `settings` objects.
    - Special passage names and tags.
    - Passage names in macro arguments and attributes.
    - Keywords in macro arguments and TwineScript.
    - Audio tracks, groups, and playlist IDs.
    - Templates.
    - Members of the custom macro's `this` object and passage objects from `Story.get()` or `Story.find()`.
    - Story variables, `setup` properties, and settings through a local name in script passages and `<<script>>`.
    - Widget special variables (`$args` (before 2.36.0), and `_args` and `_contents` (after 2.36.0)).
- SugarCube: New quick fixes.
    - Unquoted variable names in receivers.
    - `Config.saves.slots` when deprecated.
    - Deprecated macros that have drop-in replacements.
    - Deprecated `$args` in widgets when used as of SugarCube 2.36.0.
- SugarCube: A bunch of new warnings.
    - If a passage uses a name declared in story JavaScript with `var`, `let`, `const`, `function` or `class`, since SugarCube doesn't expose those variables.
    - Use of deprecated API methods, property reads, task objects (like `prerender`), `Config` settings, variables (like `$args` in widgets as of SugarCube 2.36.0), custom macro's `this` properties (like `this.contextHas()`) , and passage objects from e.g. `Story.get()`.
    - SugarCube: A macro that'll be output as plain text instead of actually run because it's inside markup, like `<a title="<<print $x>>">` or `[[<<print $x>>|P]]` or an `<svg>` element.
    - Special story variables `_args` and `_contents` used outside of `<<widget>>` macros.
    - Use of API functions or object methods that don't yet exist in your version of SugarCube.
    - Macros inside link setters (such as `[[passage][<<set $var to 1>>]]`), since they're not evaluated.
    - Deprecated macros, which previously were only marked as deprecated but raised no warning.
- Chapbook: Story variables and properties in script passages and `[JavaScript]` modifier blocks are now properly indexed, including those set in calls to `engine.state.set()`.
- Chapbook: Warns if an insert, var section, or `[Javascript]` block uses a name declared in story JavaScript with `var`, `let`, `const`, `function` or `class`, since Chapbook doesn't expose those variables.

### Removed

- Removed extension options to enable or disable warnings on unknown macro and unknown passage references, as all diagnostics can now be disabled on a project or per-passage basis.

### Changed

- The extension now needs VS Code 1.91 or later.
- The extension now offers to set up the workspace's directories when the extension starts instead of waiting until a `.twee` file is opened.
- Building stops if `tt3.config.json` has an error in it, instead of using the last settings that worked.
- The "Run Twine game" button doesn't appear until after a game is built.
- Run Game no longer tries to open `story.html` when it doesn't know the game's filename. It opens the last game you built or, if you haven't built one, asks you to build the game or open a Twee file.
- When a passage, template, audio ID, or widget name is defined more than once, Go to Definition offers every definition, Find All References lists them all, and Rename renames them all, instead of picking one based on file order.

### Fixed

- When running a game in VS Code, error modals are now shown in VS Code instead of being silently swallowed.
- Deconflicted language scope names with T3LT. (issue #10)
- Typing a new story format or version in `StoryData` no longer triggers a download prompt and reindex for every intermediate value.
- Changing only the capitalization of a story format's name (e.g. `Sugarcube` to `SugarCube`) no longer re-downloads or reindexes.
- Extraneous text after an expression now raises an error.
- Checks for deprecated and not-yet-available functions/macros/inserts now work properly.
- If one of the project's folders can't be created after you accept the offer to create them, the others now still are, and an error says which failed and why.
- Closing a Twee file that isn't part of the project now removes its passages, so links to them are reported as missing.
- Problems in a Twee file now update when a change to another file causes or fixes them, even if neither file is open.
- Opening a Twee or `.js` file just as the extension is reading it from disk no longer makes the extension use the text on disk instead of what's in the editor.
- Fixed a bunch of issues arising from files and folders being renamed, moved, or deleted.
    - Renaming or deleting files now properly updates all diagnostics.
    - Deleting, renaming, moving or adding a folder now updates everything the extension knows about the Twee, `.js` and T3LT config files in it.
    - Problems in a Twee file that isn't open no longer stay in the Problems panel after the file is deleted, renamed or excluded from the project.
- Fixed issues involving project (re-)indexing.
    - The extension no longer shows false warnings about missing passages and unset variables while it's first indexing the project. Renaming is refused until the project has been indexed, since it would miss files that aren't open.
    - Editing or renaming while the project is being reindexed no longer shows false warnings about missing passages and unset variables, or misses files when renaming.
    - If the project's files aren't found when re-indexing, the extension no longer forgets the passages, variables, and story format in files that aren't open.
    - If a `.js` file changes, is deleted, or leaves the project just as the extension is reading it from disk, the extension no longer goes on using the variables in the old version.
    - Restoring a missing story format in `StoryData` now reindexes the project, so files that aren't open no longer lose their variables and macros or keep out-of-date diagnostics.
    - A bug in the extension that makes it fail on one passage or file no longer crashes the language server or stops the rest of the project from being indexed.
- Fixed build issues.
    - Builds now show an error if a folder in `includeSourcePaths` can't be read, such as one without read permission, instead of silently leaving out its files.
    - `includeSourcePaths` entries that are symbolic links to folders now work, instead of having their files left out of builds without any message. Broken links are now reported as missing.
    - The Watch tasks now rebuild the story when a `.tw` file changes, not just a `.twee` file.
- SugarCube: Improved syntax highlighting of twee links.
- SugarCube: Fixed parsing of special variables in `<<script>>` macros.
- SugarCube: No longer incorrectly indexes apparent story variables in non-data HTML attributes.
- SugarCube: Now correctly places the end of diagnostic squiggles on TwineScript expressions.
- SugarCube: Now indexes variables and expressions used in passage parameters (e.g. `<<goto $q>>`).
- SugarCube: Now properly handles `;`-separated expressions in TwineScript where legal.
- SugarCube: Now properly indexes image links.
- SugarCube: Now properly handles comma-separated lists in `<<unset>>`.
- SugarCube: The `<<choice>>` macro is now named "choice" and not "actions", whoops.
- SugarCube: Variables with multiple sigils now index properly, for those of you using `$$cashmoney` as a variable name or accessors like `$x[$$key]` in passage text.
- SugarCube: Properties that contain word operators like `$p.to` no longer cause wrong errors.
- SugarCube: Quotes or word operators in TwineScript template literals like ``<<set $m to `it's ${$x to 1}` + 'a'>>`` no longer cause wrong errors.
- SugarCube: Now matches attribute names case-insensitively the way SugarCube does, fixing references, diagnostics, and completions for case-mixed attributes.
- SugarCube: No longer incorrectly finds macros and markup inside `<svg>` tags.
- SugarCube: No longer incorrectly reports `<<endname>>` closing a container widget as an unknown macro.
- SugarCube: Now lets strings in macro arguments span multiple lines.
- SugarCube: Now parses image markup in `<style>` blocks.
- SugarCube: A macro named after a built-in JavaScript object property, like `<<constructor>>` or `<<toString>>`, no longer crashes the extension's language server.
- SugarCube: Syntax errors in TwineScript now say the actual TwineScript, like `gte`, instead of the JavaScript it's turned into, like `>=`.
- SugarCube: A bunch of fixes to completions:
    - Now includes story variables and properties only assigned to in e.g. `<<set>>` macros.
    - They no longer miss variables like `$_variable` or `_$variable` or properties after an API object's name like `Save.browser`.
    - Member-less API objects now show up in completions, as do properties on the `SugarCube` object.
    - Only offers closing macros after `<</`.
- SugarCube: Creating, changing or deleting a T3LT config file (`*.twee-config.{json,yaml,yml}`) now updates diagnostics across the whole project.
- SugarCube: Twee files that aren't open when the extension starts are now always checked against the project's T3LT config files.
- Chapbook: Passage names and tags with special characters like `$` now complete properly.
- Chapbook: Custom inserts and modifiers with a parenthesis in a string, comment, or regular expression, like `render: () => 'a :) x'`, no longer cause a false JavaScript error. Variables set by `engine.state.set()` calls with one are now recognized, too.
- Chapbook: Renaming a variable no longer misses it in an object literal that uses it as both key and value.

## [1.1.5] - 2026 04 12

### Fixed

- Build system no longer percent-encodes spaces in included files' filenames. (issue #7)
- Spaces are now allowed in local image paths when running games.
- SugarCube: `[img]` markup images now show properly in running games. (issue #9)
- Chapbook: Inserts with a quote mark in the text between them (such as `{var1} ' {var2}`) no longer ignore the second insert.

## [1.1.4] - 2025 06 25

### Added

- Chapbook: Variable section contents are now decorated in the editor to make them more visually distinctive when editing them.

### Fixed

- Properly loads local images when running games. (issue #5)
- Chapbook: Modifier completions now work as expected when the cursor is at a semicolon.
- SugarCube: Now properly recognizes the `<<repeat>>` macro. (issue #6)
- SugarCube: Warns if `<<do>>` macro is used before SugarCube 2.37.0.

## [1.1.3] - 2025 03 18

A collection of Chapbook enhancements/fixes, as well as bringing SugarCube support up to parity with [twee3-language-tools](https://github.com/cyrusfirheir/twee3-language-tools/) v0.32.0.

### Changed

- Chapbook: Insert completions aren't suggested after `{` in Javascript-modified sections.
- Chapbook: Variables are no longer auto-suggested in strings inside the vars section.
- SugarCube: Whitespace is now accepted after a `|` macro parameter variant. (twee3-language-tools issue [#176](https://github.com/cyrusfirheir/twee3-language-tools/issues/176))

### Fixed

- Build system can now build games whose source code is at the root level of the project.
- Fixed bug that caused issues if any files had no extension.
- Chapbook and SugarCube now properly handle `[script]` passages.
- Chapbook: Variables that start with `$` or `_` are now properly parsed.
- Chapbook: Removed spurious errors for a range of variable names when set in the vars section.
- Chapbook: `random.d4` and similar are no longer flagged as unrecognized variables.

## [1.1.2] - 2025 01 12

### Changed

- Reworked parsing routines to improve performance on large projects.

### Fixed

- Source code at the root level of a project is now indexed properly.
- SugarCube: Lexing errors are now logged against the correct text.
- SugarCube: Macros like `<<link>>` that accept link markup no longer cause spurious errors.
- SugarCube: Macros like `<<for>>` that take array or object containers are now parsed properly.
- SugarCube: `<<case>>` macros now accept `undefined` as a value.

## [1.1.1] - 2024 12 21

### Added

- Chapbook: Added folding ranges for modifiers.
- Chapbook: Modifier contents are now decorated in the editor to make them more visually distinctive when editing them.

### Changed

- Chapbook: Variable and property auto-completions now only include variables and properties set in a vars section.
- Chapbook: Modifiers now have a different syntax highlighting color than inserts so they're easier to distinguish.

### Fixed

- "Indexing Twine Project..." status bar item no longer hides the "Run Twine Game" item when the former appears.
- Chapbook: Fixed bug where renaming variables and properties didn't rename all variables or properties.
- Chapbook: Completions for modifiers after a semicolon no longer have an extra space.

## [1.1.0] - 2024 12 01

### Added

- The extension now shows on the status bar when the project is being indexed.
- SugarCube: Widgets defined by the `<<widget>>` macro are now parsed and recognized as macros.
- SugarCube: The `data-passage` and `data-setter` [special HTML attributes](http://www.motoslave.net/sugarcube/2/docs/#markup-html-svg-attribute-special) are now parsed.
- SugarCube: [Attribute directives](http://www.motoslave.net/sugarcube/2/docs/#markup-html-svg-attribute-directive) are now parsed.
- SugarCube: [Custom styles](https://www.motoslave.net/sugarcube/2/docs/#markup-custom-style) are now parsed.

### Changed

- SugarCube: Passages with `<<widget>>` macros now give a warning if they don't have a `widget` tag.
- SugarCube: Receiver values (like those to the `<<checkbox>>` macro) are now warned as an error if they're not a string or back-ticked expression.
- SugarCube: Parsing re-worked to speed up indexing large projects.

### Fixed

- Chapbook: Fixed bug where inserts with `{` inside quotation marks weren't parsed properly.
- SugarCube: Macros and variables are no longer parsed inside verbatim HTML markup.
- SugarCube: Comment blocks in passages are now properly ignored.
- SugarCube: `<<elseif>>` after an `<<else>>` is now flagged as an error.

## [1.0.0] - 2024 11 23

You can now run built Twine games natively in VS Code.

### Added

- You can run built Twine games directly within VS Code.
- Build system: Live reload or restart a running game on a successful build.
- Build system: You can now include files without bundling them into the `.html` file.
- Build system: New `Watch` task continuously builds the story whenever source code is changed.

### Fixed

- Chapbook: Custom inserts with defined completions are no longer listed twice in the completions list.

## [0.2.0] - 2024 11 15

The extension has a new build system to turn your games into playable `.html` files.

### Added

- New build system.
    - Compiles games into playable `.html` files.
    - Automatically downloads local copies of the story format (Chapbook and SugarCube only).

### Fixed

- Language server now correctly indexes files that have been edited but not saved.

## [0.1.2] - 2024 11 07

More updated support for SugarCube.

### Added

- SugarCube: Arguments to macros like `<<set>>` that take expressions are now fully parsed.
- SugarCube: Expressions that contain backquotes are now fully parsed.

## [0.1.1] - 2024 11 05

Updated support for SugarCube.

### Added

- SugarCube: TwineScript parsing in wiki link markup such as `[Go back->previous()]`.
- SugarCube: JavaScript/TwineScript parsing in `<<script>>` macros.
- SugarCube: CSS parsing in `<style>` tags.
- SugarCube: additional macro argument parsing.

## [0.1.0] - 2024 11 01

Initial release.
