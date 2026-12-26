import { GITHUB_REPO } from "../../lib/tasks/start.ts";

// A note the Mac wrote, its repositories as names (owner/name), each a link to it on GitHub. What's inside a longer path is
// a folder's name, and no repository.
export function NoteText({ text }: { text: string }) {
  return (
    <>
      {text.split(/((?<![\w.~/-])[A-Za-z0-9-]+\/[A-Za-z0-9._-]+[A-Za-z0-9_-])(?!\/)/).map((part, index) =>
        GITHUB_REPO.test(part) ? (
          <a key={index} className="code" href={`https://github.com/${part}`} rel="noreferrer">
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}
