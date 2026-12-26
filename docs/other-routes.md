# Claude by another route than a subscription

A team runs on your Claude subscriptions. It can also run on a Claude API key, Amazon Bedrock, Google Cloud or Microsoft
Foundry, each paid by use. One is an entry in the subscriptions list like the others:

```bash
a6g subscriptions add acme --route api                                       # asks for the key; or give it on stdin
a6g subscriptions add aws --route bedrock --region us-east-1                 # an Amazon Bedrock API key
a6g subscriptions add gcp --route google --project my-project                # this machine's own Google sign-in, no key
a6g subscriptions add azure --route foundry --resource my-resource           # a Microsoft Foundry key
a6g subscriptions models acme my-app sonnet,haiku                            # what my-app may run on it; without this, any
a6g budget my-app --weekly 200                                               # dollars: do this first
a6g subscriptions use my-app default,acme                                    # on acme when default closes
```

- **It has no week and no five hours**, so it never closes: a budget in dollars is what holds a team on it. A limit in
  percent is refused, on the entry and on a team that runs on nothing else. The spend shown is worked out from the tokens at Anthropic's prices; the bill is the provider's.
- **The key** is kept with this machine's secrets, not in a file or in T3 Code's settings. `a6g subscriptions token <name>`
  replaces it and `a6g subscriptions remove <name>` forgets it. The programs a session runs can read the key it runs on,
  so make one for the factory alone, with a spending limit at the provider.
- **Google Cloud** uses the sign-in this machine has (`gcloud auth application-default login`). Members in containers
  ([sandbox.md](sandbox.md)) can't have it, so a team with the sandbox on needs another route.
- **Models** are asked for by Anthropic's own ids, which Claude Code turns into the provider's. On Microsoft Foundry, name
  each deployment as its model (`claude-opus-5-6`). Your account needs access to every model the team's roles are on.
- A role on a model the team may not run there moves to the next subscription in its list, or waits. A session that
  starts with no model named is refused where you listed some, since Claude Code would pick one itself.
