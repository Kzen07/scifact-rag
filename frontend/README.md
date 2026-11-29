# Frontend

Not implemented yet.

The chat UI is built at stage 6, after the RAG endpoint exists (see the roadmap
in the [root README](../README.md)). It will be a small web page that sends a
claim to the backend and shows the verdict together with the cited abstracts
and their similarity scores.

The folder exists from the start so that the repository has a clear split:
`backend/` holds the API, the database schema and the indexing pipeline;
`frontend/` holds only the UI.
