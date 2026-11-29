# Frontend

A single web page for checking a claim. It is served by the backend, so there
is nothing to install or build here: start the backend and open
<http://localhost:3000>.

| File | Role |
|---|---|
| `index.html` | Page structure: the form, the verdict, the list of abstracts |
| `styles.css` | Styling, with light and dark themes following the system setting |
| `app.js` | Sends the claim to `POST /api/check` and renders the answer |

What the page shows for a claim:

- the **verdict**: supported, contradicted or not enough information, with the
  model's one-sentence explanation;
- every **abstract** that was shown to the model: its title, original SciFact
  document id, cosine **similarity** to the claim, what the model concluded
  about it, and whether it is the **evidence** behind the verdict;
- how the answer was produced: how many chunks were fetched, how many fell
  below the similarity threshold, the token budget, the model and the time.

Design choices:

- **No framework and no build step.** One form and one result view do not need
  them. `app.js` is plain JavaScript with JSDoc types and `// @ts-check`, so an
  editor still type-checks it.
- **Text is never inserted as HTML.** Abstracts and model output are untrusted
  and are written with `textContent` only.
- **Similarity and agreement are shown separately**, because a close abstract
  can just as well refute the claim.
