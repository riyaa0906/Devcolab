# Publication checklist

Suggested repository name is `devcolab`. Suggested description is “Real-time collaborative code review with durable, asynchronous multi-agent AI analysis.” Suggested topics are `code-review`, `collaboration`, `nextjs`, `socket-io`, `fastapi`, `langgraph`, `postgresql`, `redis`, and `bullmq`.

Private visibility works for an initial review and sharing with invited collaborators. Public visibility supports portfolio discovery once the owner approves the repository destination, public history, and project licensing. Review contributor identities in Git metadata before making history public.

## Licensing and attribution

The repository has no project license selection. The reference repository advertises MIT licensing. This project was independently implemented and the review identified no imported reference files or assets that require carrying its notice. Third-party packages remain subject to their own licenses. Review their notices when redistributing bundled artifacts. The local production dependency inventory includes CC-BY-4.0 for caniuse-lite, EPL-2.0 for elkjs and LGPL-3.0-or-later for the macOS arm64 libvips package. Recheck the inventory on the target platform. [Reference repository](https://github.com/om952/devcolab)

MIT is a practical portfolio option if broad reuse is welcome. Apache-2.0 is a permissive alternative with explicit patent terms. Keeping the project unlicensed leaves the default copyright position in place. The project owner should decide before a license file is added. [GitHub licensing guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)

## Commands after approval

Inspect the work and create the local documentation checkpoint after the owner approves the diff.

```sh
git status --short --branch
git diff --check
git add -- README.md docs .github/workflows/verify.yml e2e/.gitkeep package.json pnpm-lock.yaml
git diff --cached --check
git diff --cached --stat
git commit -m "chore: prepare DevColab for publication"
```

After the owner chooses a destination and visibility and creates an empty GitHub repository, verify its exact URL before setting a remote. Replace the placeholder owner with the approved account name.

```sh
remote_url=https://github.com/APPROVED_OWNER/devcolab.git
git ls-remote "$remote_url"
git remote -v
git remote add origin "$remote_url"
git remote get-url --all origin
git push -u origin main
git ls-remote --exit-code origin refs/heads/main
git rev-parse HEAD
git status --short --branch
```

Compare the remote branch hash with the approved local commit. Open the GitHub repository to verify visibility, README rendering, screenshot links and the first hosted verification workflow result.
