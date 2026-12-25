-- Public branding assets remain publicly readable but only trusted server
-- raster output can create/replace bytes. Never make an existing private bucket public.
DO $guard$
DECLARE b record;
BEGIN
 SELECT id,public INTO b FROM storage.buckets WHERE id='portal-assets' FOR UPDATE;
 IF FOUND THEN
   IF b.public IS DISTINCT FROM true THEN RAISE EXCEPTION 'BLOCKED: portal-assets is private; review before migration'; END IF;
   UPDATE storage.buckets SET file_size_limit=2097152, allowed_mime_types=ARRAY['image/png','image/webp'] WHERE id='portal-assets';
 ELSE
   INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
   VALUES('portal-assets','portal-assets',true,2097152,ARRAY['image/png','image/webp']);
 END IF;
END $guard$;
CREATE POLICY spark_portal_raster_server_insert ON storage.objects AS RESTRICTIVE
 FOR INSERT TO anon,authenticated WITH CHECK(bucket_id<>'portal-assets');
CREATE POLICY spark_portal_raster_server_update ON storage.objects AS RESTRICTIVE
 FOR UPDATE TO anon,authenticated USING(bucket_id<>'portal-assets') WITH CHECK(bucket_id<>'portal-assets');
