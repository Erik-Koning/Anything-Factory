# Reporting a security hole

Please report it privately, not in a public issue: on this repository's page on GitHub, **Security**, then **Report a
vulnerability**.

Say what you did, what happened, and the version (`a6g --version`). A small example helps. Leave out keys, and other
people's data. If you got at someone's data by accident, stop there and say so.

You'll be told that it was received, whether it's confirmed, and when a release fixes it. You'll be named in the release
notes if you'd like to be. Please give us time to fix it before you write about it.

**What counts:** a way past the sandbox; a merge without the review or checks it needs; a member taking a power that's the
operator's; a key or someone's data shown where it shouldn't be; a way into the web app; a changed release that installs.

**What's known already:** without `sandbox`, the guard is a seatbelt and not a wall. A program that sets out to get past it
can, since it runs as the user ([docs/security.md](docs/security.md)). A way past it that an ordinary instruction leads to is
still worth reporting.

Fixes go into the newest release. `a6g versions` shows yours.
