# Python

## NumPy Docstrings

Write a docstring when it tells the caller something the name and signature do not: a contract, a side effect, an error, a unit. Skip it otherwise, unless the repo's linter requires one. Use NumPy style, and include only the sections that add information.

- Keep section headers such as `Parameters`, `Returns`, `Raises`, and `Notes`.
- Keep the prose inside sections short, and preserve contracts.
- In tests and `__init__.py` files, one line is enough.

```python
def fetch_user(user_id: int) -> User:
    """Fetch a user. The cached copy may be up to 60 s old.

    Parameters
    ----------
    user_id : int
        Must not be negative.

    Returns
    -------
    User
        Fully loaded, never None.

    Raises
    ------
    ValueError
        If `user_id` is negative.
    """
```

## Comment Prefixes

Keep the prefix and edit only the text after it.

| Prefix   | Purpose                                          |
|----------|--------------------------------------------------|
| `# ##!:` | Warning, gotcha, pitfall, critical note          |
| `# ##>:` | Explanation, reason, context, business logic     |
| `# ##?:` | Question, uncertainty, needs review              |
| `# ##@:` | TODO, future improvement, planned change         |
| `# ##~:` | Workaround, hack, temporary fix                  |
| `# ##&:` | Dependency, external API behavior, library quirk |
