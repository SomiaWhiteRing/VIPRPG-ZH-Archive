CREATE TABLE public_catalog_revision (
  id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL
);
INSERT INTO public_catalog_revision VALUES(1,0);
CREATE TRIGGER public_catalog_works_insert AFTER INSERT ON works
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_works_update AFTER UPDATE OF status,audience,id,genre_group_id,engine_family,original_release_date,is_original,language,extra_json,show_on_home ON works
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_works_delete AFTER DELETE ON works
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_genres_insert AFTER INSERT ON work_genres
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_genres_update AFTER UPDATE OF id,name,group_id ON work_genres
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_genres_delete AFTER DELETE ON work_genres
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_uploaders_insert AFTER INSERT ON work_uploaders
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_uploaders_update AFTER UPDATE OF user_id,work_id ON work_uploaders
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_uploaders_delete AFTER DELETE ON work_uploaders
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_archive_versions_insert AFTER INSERT ON archive_versions
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_archive_versions_update AFTER UPDATE OF status,uploader_id,work_id ON archive_versions
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_archive_versions_delete AFTER DELETE ON archive_versions
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_characters_insert AFTER INSERT ON work_characters
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_characters_update AFTER UPDATE OF work_id,character_id ON work_characters
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_work_characters_delete AFTER DELETE ON work_characters
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_home_recommendations_insert AFTER INSERT ON home_recommendations
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_home_recommendations_update AFTER UPDATE OF work_id,sort_order ON home_recommendations
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER public_catalog_home_recommendations_delete AFTER DELETE ON home_recommendations
BEGIN UPDATE public_catalog_revision SET revision=revision+1 WHERE id=1; END;
