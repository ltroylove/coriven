-- The in-app chat's one stored conversation (open-work U-1a). Single user and one conversation:
-- no user_id and no conversations table. The conventions are 0001_initial.sql's.
--
-- content is the message's Anthropic content-block array, as JSON. Tool results are stored too, as
-- a 'user' row of tool_result blocks, which is where Anthropic's message format puts them, so a
-- reloaded conversation shows each tool's result.

CREATE TABLE chat_messages (
  id         TEXT PRIMARY KEY,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT NOT NULL CHECK (json_valid(content)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;

CREATE INDEX chat_messages_created_at_idx ON chat_messages (created_at);
