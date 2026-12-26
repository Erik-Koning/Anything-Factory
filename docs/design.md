# The site's design

For anyone, person or agent, who changes a page of the web app. The look is in one file, `web/app/globals.css`, and its
tokens are at the top. This says what it's for, which part to reach for, and what not to add.

## What it is

An instrument, not a brochure. The people who open it are asked for a decision or want to know whether something is
wrong, usually on a phone, often at night. So each page answers one question first, says it in words, and keeps the rest
a tap away.

It draws on machined things: flush surfaces, tight corners, a hairline where two parts meet, stencilled labels. Nothing
is lit, tinted or raised for its own sake. The ruled sheet behind the page is a drawing sheet's.

## Rules that hold everywhere

1. **One solid.** The cobalt fill is the commit, the one thing the page is for, and there's one in view at a time.
   Everything else is an outlined key or a quiet one.
2. **Colour says what it asks of you.** Red stops: blocked, refused, failed. Amber holds: paused, waiting on you, close to
   a limit. Green is done. A state in the ordinary run of work has no colour. A tone colours the word and its light,
   never the panel, and never says something the words don't.
3. **What floats has a shadow; nothing else does.** Menus, dialogs and toasts float. Panels are flat.
4. **A state is a line of light** along one straight edge (`--lit`), ending square.
5. **Ids, figures and part labels are mono;** sentences never are. Figures are tabular, so columns line up.
6. **Day and night are both the design.** Every colour is a token with both values. Text meets WCAG AA on every surface it
   sits on, in both.
7. **Nothing moves what you're reading.** What an action came to is a toast over the page. A page that refreshes itself
   keeps what's typed and where you were.

## Type

Two families: Geist for words, Martian Mono for ids, figures and labels. Seven sizes, and no others:

| Token       | Size | For                                                                                                  |
| ----------- | ---- | ---------------------------------------------------------------------------------------------------- |
| `--t-label` | 11   | Part labels and chips, in mono capitals; never a sentence                                            |
| `--t-fine`  | 12.5 | A time, an id, a figure in a row; the second line of a dense list                                    |
| `--t-small` | 14   | Keys, field labels, hints, table cells, a card's facts                                               |
| `--t-text`  | 15   | What's read: paragraphs, answers, what a field holds (16 on a touch screen, so a phone doesn't zoom) |
| `--t-lead`  | 17   | A panel's heading                                                                                    |
| `--t-title` | 20   | What one card or question is about                                                                   |
| `--t-page`  | 28   | The page's own heading (23 on a phone), once                                                         |

Weight before size: 650 makes a title out of text without a new step. Lines of text stop at about 76 characters.
`web/tests/unit/design.test.ts` fails on a size that isn't one of these.

## Width

Four places where a layout may change: **560** (a phone), **720** (a large phone, or half a window), **960** (a tablet) and
**1200** (a desk). The same test holds the stylesheet to them. (The header's own row also changes at 380, 1080 and 1240, where its words were seen to run out of room.) Between them things flow: grids use `auto-fit` with a
minimum, rows wrap, and a wide drawing or table scrolls sideways inside its own box. Nothing scrolls the page sideways at 360.

A touch target is 44 by 44 on a coarse pointer, whatever it looks like.

## Which part to use

| You have                                 | Use                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| A thing with a name and facts            | `.panel`, `h2`, then `.facts` (label and value)                                         |
| Several alike, each with something to do | `ul.rows` in one panel, not a panel each; `.cards` only when each stands alone          |
| A state                                  | `Chip` (`components/ui.tsx`): one or two words, with a tone only when it asks something |
| The action the page is for               | `button.primary`                                                                        |
| Another action                           | `button`; in a row, `button.s`; one rarely wanted, `button.quiet` or behind ⋯           |
| An action that can't be taken back       | `button.danger`, a dialog that says what goes, and a code                               |
| A command to run at a Mac                | `Command` (`components/command.tsx`): it wraps, and copies whole                        |
| Steps to follow at a Mac                 | An ordered list of sentences, each with its one command under it                        |
| Text somebody wrote                      | `LinkedText`; never as HTML                                                             |
| A choice of a few                        | Radios in a `fieldset`, all in view; a `select` past five or so                         |
| A choice that can't be made now          | Shown, disabled, with why beside it. Never left out                                     |
| Nothing to show                          | One sentence: what will be here, and what brings it                                     |
| Something wrong                          | What happened, then what to do, then the command. No error codes on their own           |
| Something wrong at a Mac, in its words   | `MacError`: whose error it is, the reason, what to do; what was printed under Details   |
| A time                                   | `Ago`: how long since, with the exact time in its title                                 |

A form that takes more than one screen is in numbered steps down one page, with what will happen, in words, beside it. A
field with a mistake says so under itself, and the first one gets the focus.

## Words

- Say what happens, to whom, and what to do: "This Mac hasn't reported since Tuesday. On it, run `a6g doctor`."
- A key says what it does in the words of its result: **Stop and interrupt**, not "Confirm".
- Whole sentences, sentence case, no exclamation marks, no "please", no "simply".
- One name for one thing: a team, a Mac (a computer where it may be Linux), a subscription, a task, a member.
- A guess says it's one: "about", "as last read", "an estimate".

## Before it ships

1. Look at it at 360 and 1280, day and night: `npm run looks` in `web/` takes a picture of each page and says what scrolls
   sideways or is cut off (`LOOKS=/new npm run looks` for one). Then with the longest name you can make, and with nothing.
2. Use it with the keyboard alone. The focus is always visible, and a dialog gives it back.
3. A page test (`web/tests/e2e`) that does what a person came for, and one line that checks nothing overflows at 360.
4. A new page is judged from its screenshots by someone who hasn't seen the code, and changed until it's 8 of 10 or more.
   They're asked: what is this page for, what would you press, what's in the way?
