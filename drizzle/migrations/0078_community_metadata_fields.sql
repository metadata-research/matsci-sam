CREATE TABLE "communityMetadataFields" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "communityMetadataFields_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"communityId" integer NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"datatype" text NOT NULL,
	"unit" text,
	"createdById" integer NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	"retiredAt" timestamp with time zone,
	"retiredById" integer,
	CONSTRAINT "community_metadata_field_key" UNIQUE("communityId","key"),
	CONSTRAINT "community_metadata_field_key_shape" CHECK ("communityMetadataFields"."key" ~ '^[A-Za-z_][A-Za-z0-9_.-]{0,127}$'),
	CONSTRAINT "community_metadata_field_label" CHECK (btrim("communityMetadataFields"."label") <> '' AND char_length("communityMetadataFields"."label") <= 200),
	CONSTRAINT "community_metadata_field_description" CHECK ("communityMetadataFields"."description" IS NULL OR char_length("communityMetadataFields"."description") <= 2000),
	CONSTRAINT "community_metadata_field_datatype" CHECK ("communityMetadataFields"."datatype" IN ('decimal', 'integer', 'string', 'dateTime', 'boolean')),
	CONSTRAINT "community_metadata_field_unit" CHECK ("communityMetadataFields"."unit" IS NULL OR "communityMetadataFields"."unit" ~ '^[!-~]{1,64}$'),
	CONSTRAINT "community_metadata_field_retirement_pair" CHECK (("communityMetadataFields"."retiredAt" IS NULL) = ("communityMetadataFields"."retiredById" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "communityMetadataFields" ADD CONSTRAINT "communityMetadataFields_communityId_communities_id_fk" FOREIGN KEY ("communityId") REFERENCES "public"."communities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communityMetadataFields" ADD CONSTRAINT "communityMetadataFields_createdById_users_id_fk" FOREIGN KEY ("createdById") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "communityMetadataFields" ADD CONSTRAINT "communityMetadataFields_retiredById_users_id_fk" FOREIGN KEY ("retiredById") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;