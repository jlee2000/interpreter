# Decisions

Choices made during the unattended run, each with what, why and the alternative. Newest at the bottom; `REPORT.md` re-orders them by consequence.

## D-001: commit author name is the GitHub login

- **What:** the repo-local `user.name` is set to the GitHub login and `user.email` to the GitHub noreply address.
- **Why:** the repository is public and must not contain the owner's name. Commit metadata is part of the repository, and the machine's global git name may be a real name.
- **Alternative:** keep the global git name. Rejected because it could publish a real name in every commit.
