```json
{
  "title": "Working With Release Tags",
  "author": "",
  "site": "example.com",
  "published": ""
}
```

Release tags mark immutable points in a repository history so teams can reproduce published builds reliably.

## Creating and verifying tags

Annotated tags store the tagger name, date, and release summary as a full repository object rather than a bare pointer to a commit hash. Because they carry metadata and can be cryptographically signed, annotated tags are preferred over lightweight tags for every public release.

Before pushing a release tag to a shared remote, verify that the continuous integration suite passed on the exact commit being tagged and that the changelog version matches the package manifest. Automated publishing workflows typically listen for tags matching a semantic version prefix and build release artifacts directly from that snapshot.

Once a tag has been pushed to a public mirror or consumed by a package registry, avoid deleting or moving it to a different commit. Downstream builds cache checksums against the original archive, so rewriting a published tag causes verification failures for existing users. Publish a new patch version instead.