# Security Notes

This repo is intentionally local-first.

- Do not commit raw activity logs, private browser history, screen captures, or daily notes from a real user.
- Keep any provider keys in environment variables only.
- Review `examples/` before publishing your own fork; they should stay synthetic or redacted.
- If you enable `--submit`, point it at a trusted API you control. The CLI will send PATCH and POST requests with task metadata.
