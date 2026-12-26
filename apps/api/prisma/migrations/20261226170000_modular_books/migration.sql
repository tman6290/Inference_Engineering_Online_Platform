-- CreateTable
CREATE TABLE "Book" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "sourceKind" TEXT NOT NULL DEFAULT 'builtin',
    "accent" TEXT NOT NULL DEFAULT 'emerald',
    "coverImage" BYTEA,
    "coverMime" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastOpenedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Book_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SectionDigest" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "lessonId" TEXT NOT NULL,
    "json" JSONB NOT NULL,
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SectionDigest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SectionBank" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "sectionNumber" TEXT NOT NULL,
    "json" JSONB NOT NULL,
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SectionBank_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SectionExercise" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "exerciseId" TEXT NOT NULL,
    "sectionNumber" TEXT NOT NULL,
    "json" JSONB NOT NULL,
    "model" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SectionExercise_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GenerationJob" (
    "id" TEXT NOT NULL,
    "bookId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "completedCount" INTEGER NOT NULL DEFAULT 0,
    "totalCount" INTEGER NOT NULL DEFAULT 1,
    "message" TEXT,
    "error" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "GenerationJob_pkey" PRIMARY KEY ("id")
);

-- Seed the default built-in book so existing rows satisfy foreign keys immediately.
INSERT INTO "Book" ("id", "slug", "title", "sourceKind", "accent", "isDefault", "updatedAt")
VALUES ('inference-engineering', 'inference-engineering', 'Inference Engineering', 'builtin', 'emerald', true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- CreateIndex for new tables
CREATE UNIQUE INDEX "Book_slug_key" ON "Book"("slug");
CREATE UNIQUE INDEX "SectionDigest_bookId_lessonId_key" ON "SectionDigest"("bookId", "lessonId");
CREATE UNIQUE INDEX "SectionBank_bookId_sectionNumber_key" ON "SectionBank"("bookId", "sectionNumber");
CREATE UNIQUE INDEX "SectionExercise_bookId_exerciseId_key" ON "SectionExercise"("bookId", "exerciseId");
CREATE INDEX "SectionExercise_bookId_sectionNumber_idx" ON "SectionExercise"("bookId", "sectionNumber");
CREATE INDEX "GenerationJob_bookId_createdAt_idx" ON "GenerationJob"("bookId", "createdAt");

-- Drop old foreign keys on book content tables before reshaping keys
ALTER TABLE "Section" DROP CONSTRAINT "Section_chapterNumber_fkey";
ALTER TABLE "Subsection" DROP CONSTRAINT "Subsection_sectionNumber_fkey";
ALTER TABLE "Figure" DROP CONSTRAINT "Figure_chapterNumber_fkey";
ALTER TABLE "Figure" DROP CONSTRAINT "Figure_sectionNumber_fkey";
ALTER TABLE "Figure" DROP CONSTRAINT "Figure_subsectionNumber_fkey";
ALTER TABLE "FigureImage" DROP CONSTRAINT "FigureImage_figureNumber_fkey";

-- Migrate BookPage
ALTER TABLE "BookPage" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
UPDATE "BookPage" SET "id" = 'inference-engineering:page:' || "slug" WHERE "id" IS NULL;
ALTER TABLE "BookPage" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "BookPage" DROP CONSTRAINT "BookPage_pkey";
ALTER TABLE "BookPage" ADD CONSTRAINT "BookPage_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "BookPage_bookId_slug_key" ON "BookPage"("bookId", "slug");

-- Migrate Chapter
ALTER TABLE "Chapter" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
UPDATE "Chapter" SET "id" = 'inference-engineering:chapter:' || "number"::text WHERE "id" IS NULL;
ALTER TABLE "Chapter" ALTER COLUMN "id" SET NOT NULL;
DROP INDEX "Chapter_slug_key";
ALTER TABLE "Chapter" DROP CONSTRAINT "Chapter_pkey";
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "Chapter_bookId_number_key" ON "Chapter"("bookId", "number");
CREATE UNIQUE INDEX "Chapter_bookId_slug_key" ON "Chapter"("bookId", "slug");

-- Migrate Section
ALTER TABLE "Section" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering',
ADD COLUMN "chapterId" TEXT;
UPDATE "Section" s
SET "id" = 'inference-engineering:section:' || s."number",
    "chapterId" = c."id"
FROM "Chapter" c
WHERE c."bookId" = 'inference-engineering' AND c."number" = s."chapterNumber";
ALTER TABLE "Section" ALTER COLUMN "id" SET NOT NULL,
ALTER COLUMN "chapterId" SET NOT NULL;
DROP INDEX "Section_orderIndex_key";
ALTER TABLE "Section" DROP CONSTRAINT "Section_pkey";
ALTER TABLE "Section" ADD CONSTRAINT "Section_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "Section_bookId_number_key" ON "Section"("bookId", "number");
CREATE UNIQUE INDEX "Section_bookId_orderIndex_key" ON "Section"("bookId", "orderIndex");
CREATE INDEX "Section_chapterId_idx" ON "Section"("chapterId");

-- Migrate Subsection
ALTER TABLE "Subsection" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering',
ADD COLUMN "sectionId" TEXT;
UPDATE "Subsection" sub
SET "id" = 'inference-engineering:subsection:' || sub."number",
    "sectionId" = s."id"
FROM "Section" s
WHERE s."bookId" = 'inference-engineering' AND s."number" = sub."sectionNumber";
ALTER TABLE "Subsection" ALTER COLUMN "id" SET NOT NULL,
ALTER COLUMN "sectionId" SET NOT NULL;
DROP INDEX "Subsection_sectionNumber_idx";
ALTER TABLE "Subsection" DROP CONSTRAINT "Subsection_pkey";
ALTER TABLE "Subsection" ADD CONSTRAINT "Subsection_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "Subsection_bookId_number_key" ON "Subsection"("bookId", "number");
CREATE INDEX "Subsection_sectionId_idx" ON "Subsection"("sectionId");

-- Migrate Figure
ALTER TABLE "Figure" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering',
ADD COLUMN "chapterId" TEXT,
ADD COLUMN "sectionId" TEXT,
ADD COLUMN "subsectionId" TEXT;
UPDATE "Figure" SET "id" = 'inference-engineering:figure:' || "number" WHERE "id" IS NULL;
UPDATE "Figure" f
SET "chapterId" = c."id"
FROM "Chapter" c
WHERE c."bookId" = 'inference-engineering' AND f."chapterNumber" IS NOT NULL AND c."number" = f."chapterNumber";
UPDATE "Figure" f
SET "sectionId" = s."id"
FROM "Section" s
WHERE s."bookId" = 'inference-engineering' AND f."sectionNumber" IS NOT NULL AND s."number" = f."sectionNumber";
UPDATE "Figure" f
SET "subsectionId" = sub."id"
FROM "Subsection" sub
WHERE sub."bookId" = 'inference-engineering' AND f."subsectionNumber" IS NOT NULL AND sub."number" = f."subsectionNumber";
ALTER TABLE "Figure" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "Figure" DROP CONSTRAINT "Figure_pkey";
ALTER TABLE "Figure" ADD CONSTRAINT "Figure_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "Figure_bookId_number_key" ON "Figure"("bookId", "number");

-- Migrate FigureImage
ALTER TABLE "FigureImage" ADD COLUMN "figureId" TEXT;
UPDATE "FigureImage" fi
SET "figureId" = f."id"
FROM "Figure" f
WHERE f."bookId" = 'inference-engineering' AND f."number" = fi."figureNumber";
ALTER TABLE "FigureImage" ALTER COLUMN "figureId" SET NOT NULL;
ALTER TABLE "FigureImage" DROP CONSTRAINT "FigureImage_pkey";
ALTER TABLE "FigureImage" DROP COLUMN "figureNumber";
ALTER TABLE "FigureImage" ADD CONSTRAINT "FigureImage_pkey" PRIMARY KEY ("figureId");

-- Migrate GlossaryTerm
ALTER TABLE "GlossaryTerm" ADD COLUMN "id" TEXT,
ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
UPDATE "GlossaryTerm" SET "id" = 'inference-engineering:glossary:' || "slug" WHERE "id" IS NULL;
ALTER TABLE "GlossaryTerm" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "GlossaryTerm" DROP CONSTRAINT "GlossaryTerm_pkey";
ALTER TABLE "GlossaryTerm" ADD CONSTRAINT "GlossaryTerm_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "GlossaryTerm_bookId_slug_key" ON "GlossaryTerm"("bookId", "slug");

-- Migrate study / progress / pod / project tables
ALTER TABLE "LessonProgress" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
ALTER TABLE "LessonProgress" DROP CONSTRAINT "LessonProgress_pkey";
ALTER TABLE "LessonProgress" ADD CONSTRAINT "LessonProgress_pkey" PRIMARY KEY ("userId", "bookId", "lessonId");

ALTER TABLE "ReadingEvent" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
DROP INDEX "ReadingEvent_userId_lessonId_idx";
CREATE INDEX "ReadingEvent_userId_bookId_lessonId_idx" ON "ReadingEvent"("userId", "bookId", "lessonId");

ALTER TABLE "ConfidenceRating" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
DROP INDEX "ConfidenceRating_userId_lessonId_createdAt_idx";
CREATE INDEX "ConfidenceRating_userId_bookId_lessonId_createdAt_idx" ON "ConfidenceRating"("userId", "bookId", "lessonId", "createdAt");

ALTER TABLE "Note" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
ALTER TABLE "Note" DROP CONSTRAINT "Note_pkey";
ALTER TABLE "Note" ADD CONSTRAINT "Note_pkey" PRIMARY KEY ("userId", "bookId", "lessonId");

ALTER TABLE "Answer" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
DROP INDEX "Answer_userId_lessonId_idx";
CREATE INDEX "Answer_userId_bookId_lessonId_idx" ON "Answer"("userId", "bookId", "lessonId");

ALTER TABLE "Attempt" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
DROP INDEX "Attempt_userId_sectionNumber_idx";
CREATE INDEX "Attempt_userId_bookId_sectionNumber_idx" ON "Attempt"("userId", "bookId", "sectionNumber");

ALTER TABLE "ExerciseReveal" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
ALTER TABLE "ExerciseReveal" DROP CONSTRAINT "ExerciseReveal_pkey";
ALTER TABLE "ExerciseReveal" ADD CONSTRAINT "ExerciseReveal_pkey" PRIMARY KEY ("userId", "bookId", "exerciseId");

ALTER TABLE "Duel" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
CREATE INDEX "Duel_bookId_idx" ON "Duel"("bookId");

ALTER TABLE "Project" ADD COLUMN "bookId" TEXT NOT NULL DEFAULT 'inference-engineering';
DROP INDEX "Project_number_key";
CREATE UNIQUE INDEX "Project_bookId_number_key" ON "Project"("bookId", "number");

-- AddForeignKey
ALTER TABLE "BookPage" ADD CONSTRAINT "BookPage_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Section" ADD CONSTRAINT "Section_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Section" ADD CONSTRAINT "Section_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Subsection" ADD CONSTRAINT "Subsection_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Subsection" ADD CONSTRAINT "Subsection_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Figure" ADD CONSTRAINT "Figure_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Figure" ADD CONSTRAINT "Figure_chapterId_fkey" FOREIGN KEY ("chapterId") REFERENCES "Chapter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Figure" ADD CONSTRAINT "Figure_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Figure" ADD CONSTRAINT "Figure_subsectionId_fkey" FOREIGN KEY ("subsectionId") REFERENCES "Subsection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FigureImage" ADD CONSTRAINT "FigureImage_figureId_fkey" FOREIGN KEY ("figureId") REFERENCES "Figure"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GlossaryTerm" ADD CONSTRAINT "GlossaryTerm_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SectionDigest" ADD CONSTRAINT "SectionDigest_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SectionBank" ADD CONSTRAINT "SectionBank_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SectionExercise" ADD CONSTRAINT "SectionExercise_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "GenerationJob" ADD CONSTRAINT "GenerationJob_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;
