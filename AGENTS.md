# ApplyTally engineering

Read FEATURE_STATUS.md and SPEC.md before modifying product behavior. Keep the feature inventory current with dated verification and remaining gaps.

Keep provider credentials server-side. Treat page, CSV and provider data as untrusted. Use bounded inputs, validate contracts, preserve evidence provenance, and require user approval for browser writes. Applications must remain under the user's control. Use synthetic data in tests.

Use TypeScript strict and Go standard tooling. Run the extension build and applicable browser tests, Go tests and go vet. Report actual verification results and deployment status.
