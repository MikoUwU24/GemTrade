-- migrate:up
ALTER TABLE blog_posts
  ADD COLUMN kind text NOT NULL DEFAULT 'official' CHECK (kind IN ('official', 'community')),
  ADD COLUMN moderation text NOT NULL DEFAULT 'none' CHECK (moderation IN ('none', 'auto_hidden', 'removed')),
  ADD COLUMN moderation_reason text NULL CHECK (length(moderation_reason) <= 500),
  ADD COLUMN first_published_at timestamptz NULL,
  ADD COLUMN deleted_at timestamptz NULL,
  ADD CONSTRAINT blog_posts_community_category_check
    CHECK (kind = 'official' OR category IN ('knowledge', 'market_view'));
CREATE INDEX blog_posts_community_author_idx ON blog_posts (author_id, created_at DESC) WHERE kind = 'community';

CREATE TABLE blog_authors (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  blocked_at timestamptz NULL,
  blocked_reason text NULL CHECK (length(blocked_reason) <= 500),
  blocked_by uuid NULL REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE blog_likes (
  post_id uuid NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX blog_likes_user_idx ON blog_likes (user_id);

CREATE TABLE blog_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  parent_id uuid NULL,
  user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (length(body) <= 1000),
  moderation text NOT NULL DEFAULT 'none' CHECK (moderation IN ('none', 'auto_hidden', 'removed')),
  moderation_reason text NULL CHECK (length(moderation_reason) <= 500),
  deleted_at timestamptz NULL,
  edited_at timestamptz NULL,
  created_at timestamptz NOT NULL,
  CHECK (length(body) >= 1 OR deleted_at IS NOT NULL),
  UNIQUE (id, post_id),
  -- A reply always belongs to the post of its parent.
  FOREIGN KEY (parent_id, post_id) REFERENCES blog_comments (id, post_id) ON DELETE CASCADE
);
CREATE INDEX blog_comments_thread_idx ON blog_comments (post_id, created_at, id);
CREATE INDEX blog_comments_parent_idx ON blog_comments (parent_id);
CREATE INDEX blog_comments_user_idx ON blog_comments (user_id, created_at);

CREATE TABLE blog_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  comment_id uuid NULL REFERENCES blog_comments(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('spam', 'trading_advice', 'abuse', 'other')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  resolved_at timestamptz NULL,
  created_at timestamptz NOT NULL,
  CHECK (num_nonnulls(post_id, comment_id) = 1),
  UNIQUE (post_id, reporter_id),
  UNIQUE (comment_id, reporter_id)
);
CREATE INDEX blog_reports_reporter_idx ON blog_reports (reporter_id);

ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'alert_fired', 'alert_expired', 'alert_disabled', 'order_filled', 'margin_warning',
      'margin_liquidation', 'futures_settled', 'email_limit_reached', 'screen_changed',
      'backtest_done', 'conditional_triggered', 'conditional_rejected', 'calendar_event',
      'market_degraded', 'blog_moderated', 'blog_comment', 'blog_reply'
    )
  );

-- migrate:down
DELETE FROM notifications WHERE type IN ('blog_moderated', 'blog_comment', 'blog_reply');
ALTER TABLE notifications
  DROP CONSTRAINT notifications_type_check,
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'alert_fired', 'alert_expired', 'alert_disabled', 'order_filled', 'margin_warning',
      'margin_liquidation', 'futures_settled', 'email_limit_reached', 'screen_changed',
      'backtest_done', 'conditional_triggered', 'conditional_rejected', 'calendar_event',
      'market_degraded'
    )
  );
DROP TABLE blog_reports;
DROP TABLE blog_comments;
DROP TABLE blog_likes;
DROP TABLE blog_authors;
DELETE FROM blog_posts WHERE kind = 'community';
DROP INDEX blog_posts_community_author_idx;
ALTER TABLE blog_posts
  DROP CONSTRAINT blog_posts_community_category_check,
  DROP COLUMN kind, DROP COLUMN moderation, DROP COLUMN moderation_reason,
  DROP COLUMN first_published_at, DROP COLUMN deleted_at;
