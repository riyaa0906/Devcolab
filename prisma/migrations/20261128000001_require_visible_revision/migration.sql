CREATE OR REPLACE FUNCTION devcolab_validate_line_bounds() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    line_count integer;
BEGIN
    IF TG_TABLE_NAME = 'Comment' THEN
        SELECT 1 + length(r.source) - length(replace(r.source, E'\n', ''))
          INTO line_count
          FROM "FileRevision" r
          WHERE (r."sessionId", r."fileId", r.version) = (NEW."sessionId", NEW."fileId", NEW.version);
    ELSE
        SELECT 1 + length(r.source) - length(replace(r.source, E'\n', ''))
          INTO line_count
          FROM "AIReviewFile" f
          JOIN "FileRevision" r ON (r."sessionId", r."fileId", r.version) = (f."sessionId", f."fileId", f.version)
          WHERE (f."reviewId", f."fileId") = (NEW."reviewId", NEW."fileId");
    END IF;

    -- A concurrent insert that is not yet visible cannot bypass range validation.
    IF line_count IS NULL THEN
        RAISE EXCEPTION 'Referenced revision must be visible before creating a line range'
            USING ERRCODE = '23503';
    END IF;
    IF NEW."endLine" > line_count THEN
        RAISE EXCEPTION 'Line range exceeds the immutable revision'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
