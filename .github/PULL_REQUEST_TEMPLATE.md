## Summary

<!-- Describe what changed and why. -->

## Security & Privacy Checklist

- [ ] No real secrets, tokens, `.env` files, private hostnames, or personal LAN IPs included
- [ ] All new/modified tool outputs flow through the centralized `Redactor`
- [ ] External/untrusted text is fenced appropriately
- [ ] Mutations follow `T2` plan/confirm or `T3` passkey step-up rules

## Verification

- [ ] `pnpm build`
- [ ] `pnpm typecheck`
- [ ] `pnpm lint` & `pnpm format:check`
- [ ] `pnpm test` & `pnpm eval`
- [ ] `pnpm check:secrets`
- [ ] `pnpm docs:generate` (if tools, resources, or prompts changed)
