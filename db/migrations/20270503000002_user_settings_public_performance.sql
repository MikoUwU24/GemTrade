-- migrate:up
ALTER TABLE public.user_settings
  ADD COLUMN public_performance boolean NOT NULL DEFAULT false;

-- migrate:down
ALTER TABLE public.user_settings
  DROP COLUMN IF EXISTS public_performance;
