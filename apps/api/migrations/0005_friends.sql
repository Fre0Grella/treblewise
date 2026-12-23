-- The colour of someone's dart flight, 0 to 5; none until they pick one.
-- contacts.rule can now also be 'asked': other_id wants to be friends, and waits for account_id's answer.
ALTER TABLE accounts ADD COLUMN colour INTEGER;
