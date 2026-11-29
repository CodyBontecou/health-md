# Android marketing screenshots

`enhance.py` turns the scaffold PNGs in the numbered folders into polished
store screenshots with FLUX Kontext Pro on Replicate.

## Configuration

The script reads its Replicate credential from the environment and exits
without making a request when it is missing:

| Variable | Required | Purpose |
| --- | --- | --- |
| `REPLICATE_API_TOKEN` | yes | Replicate API token used as the bearer credential. |

Keep the token in your shell or an untracked local file, never in this
repository:

```sh
export REPLICATE_API_TOKEN=...   # from https://replicate.com/account/api-tokens
python3 apps/android/screenshots/enhance.py            # all slugs
python3 apps/android/screenshots/enhance.py 01-export-locally
```

`scripts/ci/test_no_hardcoded_secrets.py` fails CI if a credential-shaped
literal is committed anywhere in the tree.
