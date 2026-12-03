# Archeion board

How to read the Archeion board, which lists every fact that holds in Isoloop today and each decision that changed it.

## When to use it

Open the [Archeion board](https://isoloop.dev/rules/) when you want to know whether something is decided, since when it holds, or what it replaced. A default, a limit, an error code or an alternative that was turned down is each a rule. To learn how to use a feature, read its guide: the guides are the reference, and the board is the record behind them.

## What a rule is

A **rule** is one fact, as it holds today: one default, one behaviour or one answer to "why not do it another way?". Each rule has:

- **An id:** a prefix for its area and a short name, such as `sup.restart-window`. An id never changes, so a link to a rule keeps working.
- **A statement:** the fact in a sentence or two, with its values (`3 restarts`, `60 000 ms`) and the option that changes it, when there is one.
- **A status:** where the fact stands.
- **Its history:** each event that touched it, newest last, with the date, a one-line reason and a link to the pull request, issue or release it came from.

| Status | Means |
| --- | --- |
| `active` | Holds in the released packages, since the version shown. |
| `decided` | Agreed and possibly merged, but not in a release yet. The version it's planned for is shown. |
| `proposed` | Put forward, not agreed yet. |
| `rejected` | An alternative that was turned down. Its reason says why. |
| `superseded` | Replaced by the rule it names. |
| `withdrawn` | Agreed, then taken back with no replacement. |

A rule about how the repository works, such as its CI or its release steps, says "in force since" a pull request in place of a version.

## Reading the board

The board is one page with six tabs, and each one opens with a number key:

| Tab | Key | What it shows |
| --- | --- | --- |
| Board | `1` | The areas as columns and their rules as cards. Pick a card for its statement, values and history. |
| Agenda | `2` | Every event, newest first, by day or by release. |
| Timeline | `3` | Each area as a lane across the days, with releases marked. |
| Hive | `4` | The rules of each area on an axis, and the links between them. |
| Map | `5` | Every rule as a point, near the areas it links to most. |
| Sources | `6` | The keywords, the decision records and the code files the rules come from. |

The search and the filters work across every tab. The range at the top narrows the page to a stretch of time or a release, and lists what changed in it.

## Limits

- **The board shows one version:** the same one as these docs. On isoloop.dev that's the current release, and rules decided for a later release show as `decided`. On next.isoloop.dev it's the next version in progress.
- **A rule isn't a promise beyond the docs.** An `active` rule describes the released behaviour. If a guide and a rule disagree, the guide is wrong or the rule is: please open an issue.
- **[Archeion](https://github.com/sabbz-dev/archeion) is a separate tool** that builds the board from the rules in the Isoloop repository. Isoloop's packages don't depend on it.

## See also

- [Limits](limits.md): what Isoloop can't hide, in one place.
- [Supervision](supervision.md) and [the bus](bus.md): the areas with the most rules.
