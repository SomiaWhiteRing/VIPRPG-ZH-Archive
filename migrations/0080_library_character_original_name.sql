-- The public catalog exposes both names for the selected character filter.
DROP TRIGGER library_character_display;
CREATE TRIGGER library_character_display AFTER UPDATE OF primary_name,original_name ON characters
WHEN NEW.primary_name IS NOT OLD.primary_name OR NEW.original_name IS NOT OLD.original_name
BEGIN UPDATE public_document_revision SET library_revision=library_revision+1 WHERE id=1; END;
