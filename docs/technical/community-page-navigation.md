# Community page navigation

A community page is at `/communities/{slug}?view={view}`. The section
definitions are in `lib/community-navigation.ts`, and
`components/communities/community-navigation.tsx` renders them as the
**Community workspace** navigation. The server checks access for each view
independently of the links that the navigation shows.

## Views

| Placement | View          | Label            | Condition                         |
| --------- | ------------- | ---------------- | --------------------------------- |
| Primary   | `vocabulary`  | Vocabulary       | Always                            |
| Primary   | `review`      | Reviews          | Always                            |
| Primary   | `work`        | My work          | Signed-in users                   |
| More      | `people`      | People           | Always                            |
| More      | `collections` | Collections      | Always                            |
| More      | `quickstart`  | Getting started  | Always                            |
| More      | `overview`    | About            | Always                            |
| More      | `surveys`     | Surveys          | The community has surveys to show |
| More      | `settings`    | Manage community | Stewards and site administrators  |

Earlier view names remain valid. The navigation marks `proposals` and
`contributions` as Reviews and `releases` as Vocabulary. A link to the About
or Getting started view with the fragment `#studies` opens the Surveys view.
A link to My work with `#workspace-tools` opens Manage community for a user
who can manage the community.

A link between views keeps the browsing context of the current page in the
query parameters `profile`, `release`, `standard`, `edition`, `layout`, `q`,
`status` and `type`. The Reviews and My work links keep only `profile` and
`release`, so that these views open at their start and not at a previously
selected review item or dialog.

## Section links within a view

`components/on-this-page.tsx` provides **On this page** links for a view with
two or more sections. The caller passes an ordered list of section IDs and
labels, built from the same conditions that render the sections. A view with
fewer than two sections shows no section links.

| View    | Sections                                                                                                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| My work | Requested feedback when a review requests the feedback of the user, Term drafts, Term imports when the user has imports, Metadata drafts when metadata fields are enabled, and Submitted and published |
| People  | People, and for stewards and site administrators also Access requests, Join link and Invitations                                                                                                       |

On a wide screen the links form a column beside the content. On a narrow
screen they are in a collapsed menu that shows the current section and closes
after a link is selected or when Escape is pressed. The current link has
`aria-current="location"`. A selected link adds the fragment to the browser
history, so Back and Forward move between sections. The current section is
determined from the position of the section headings, and the URL does not
change while the reader scrolls. The links become active after the page has
loaded in the browser.

## Return paths from My work

Drafts and imports opened from My work receive a return path to the same view.
The path includes the selected profile, release and list offsets, and a
fragment for the section of the item, such as `#term-drafts`,
`#term-imports` or `#my-field-drafts`.
