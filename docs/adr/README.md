# Architecture Decision Records

This directory contains the proposed target architecture for `git-remote-crypto`.

All initial ADRs have the `Proposed` status. They do not describe current code behavior and do not become the source of truth until they are reviewed and moved to `Accepted`.

## Review order

1. [ADR-0001: Client contract and library boundaries](0001-client-contract.md)
2. [ADR-0002: Data and encryption model](0002-encryption-model.md)
3. [ADR-0003: Git object graph and OIDs](0003-git-object-graph.md)
4. [ADR-0004: Runtime adapters and transports](0004-runtime-and-transports.md)
5. [ADR-0005: End-to-end verification](0005-end-to-end-verification.md)
6. [ADR-0006: Module boundaries within `src`](0006-src-module-boundaries.md)

ADR-0003 depends on the data model in ADR-0002. Implementation must not start with the filesystem adapter or network code before ADR-0001 through ADR-0003 have been reviewed.

## Record format

Each ADR contains:

- a status: `Proposed`, `Accepted`, `Rejected`, or `Superseded`;
- context and requirements;
- a decision;
- considered alternatives;
- consequences and limitations;
- a verification method.

Changes to an accepted decision are recorded through a new ADR referencing the superseded one or through an explicit documented review, not by silently rewriting the old decision.

## Relationship to other documentation

`docs/architecture.md` and `docs/user_scenarios.md` describe the previous implementation. Until these ADRs have been reviewed, those documents must not be used to confirm the target architecture. Once the ADRs are accepted, the older documents must be aligned with the decisions or archived.

