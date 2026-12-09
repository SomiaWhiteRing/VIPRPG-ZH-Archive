-- These display fields and non-spoiler links travel with the public catalog.
CREATE TRIGGER library_uploader_display AFTER UPDATE OF display_name,status ON users
WHEN NEW.display_name IS NOT OLD.display_name OR NEW.status IS NOT OLD.status
BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;

CREATE TRIGGER library_character_display AFTER UPDATE OF primary_name ON characters
WHEN NEW.primary_name IS NOT OLD.primary_name
BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;

CREATE TRIGGER library_character_spoiler AFTER UPDATE OF spoiler_level ON work_characters
WHEN (NEW.spoiler_level=0) <> (OLD.spoiler_level=0)
BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;

CREATE TRIGGER library_creator_publication AFTER UPDATE OF public_at ON creators
WHEN (NEW.public_at IS NULL) <> (OLD.public_at IS NULL)
BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
