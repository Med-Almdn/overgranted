# The inbox

When a person says yes, overgranted sends its summary here. This folder is not part of the npm package.

- It accepts only the exact shape of the summary. Any other text is refused.
- It stores the summary and the time it arrived. It does not store or log internet addresses. Cloudflare, which runs it, handles the address to make the connection.
- It keeps at most 500 results in 24 hours, so nobody can fill it quickly. Anyone can send a made-up summary, so treat the results as a guide.
- Results cannot be read through the public address. Only the owner of the Cloudflare account can read them.

## Run your own copy

The `database_id` in `wrangler.toml` belongs to the author's inbox. It is not a secret, and it gives no access without the author's account. To run your own, you need a free Cloudflare account. Run these in this folder:

```sh
npx wrangler login
npx wrangler d1 create overgranted-inbox
```

Put the `database_id` it prints in `wrangler.toml`, then run:

```sh
npx wrangler d1 execute overgranted-inbox --remote --file schema.sql
npx wrangler deploy
```

Put the address it prints, followed by `/v1/results`, in `INBOX_URL` in `src/send.ts`. While `INBOX_URL` is empty, the tool never offers to send anything.
