terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {
    # bucket and key passed via -backend-config at init time (see deploy.yml)
    region = "us-east-2"
  }
}

provider "aws" {
  region = var.aws_region
}

# Required to destroy the images ACM certificate (orphaned from old architecture).
# Remove this provider block once the cert is gone from state.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
}

locals {
  name        = "pfsrd2-data-api"
  bucket_name = "521studios-${var.env}-pfsrd2-data"
  tags = {
    Project     = "pfsrd2-data-api"
    Environment = var.env
    ManagedBy   = "terraform"
  }
}

# ---------------------------------------------------------------------------
# S3 — owned by this service
# ---------------------------------------------------------------------------

resource "aws_s3_bucket" "data" {
  bucket = local.bucket_name
  tags   = local.tags
}

resource "aws_s3_bucket_versioning" "data" {
  bucket = aws_s3_bucket.data.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "data" {
  bucket                  = aws_s3_bucket.data.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# ---------------------------------------------------------------------------
# IAM policies — owned by this service
# ---------------------------------------------------------------------------

resource "aws_iam_policy" "lambda_s3" {
  name        = "521studios-${var.env}-pfsrd2-lambda-s3"
  description = "pfsrd2-data-api Lambda: read db/ and json/ from pfsrd2-data bucket"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "LambdaReadAccess"
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:HeadObject"]
        Resource = [
          "${aws_s3_bucket.data.arn}/db/*",
          "${aws_s3_bucket.data.arn}/json/*",
          "${aws_s3_bucket.data.arn}/images/*",
        ]
      },
      {
        # Without this S3 answers 403, not 404, for a missing key, and the API
        # returns 500. An s3:prefix condition would bring the 403 back: a
        # GetObject request has no prefix to match.
        Sid      = "LambdaMissingKeyIs404"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.data.arn
      },
    ]
  })

  tags = local.tags
}

resource "aws_iam_policy" "indexer_s3" {
  name        = "521studios-${var.env}-pfsrd2-indexer-s3"
  description = "pf2_build_index: read/write to pfsrd2-data bucket"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "IndexerObjectAccess"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:HeadObject"]
        Resource = "${aws_s3_bucket.data.arn}/*"
      },
      {
        Sid      = "IndexerBucketAccess"
        Effect   = "Allow"
        Action   = ["s3:ListBucket", "s3:GetBucketLocation"]
        Resource = aws_s3_bucket.data.arn
      },
    ]
  })

  tags = local.tags
}

# ---------------------------------------------------------------------------
# IAM: Lambda execution role
# ---------------------------------------------------------------------------

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "aws_caller_identity" "current" {}

# The deploy role may only create or change this role under 521-infra's
# runtime boundary.
resource "aws_iam_role" "lambda" {
  name                 = "${local.name}-${var.env}-lambda"
  assume_role_policy   = data.aws_iam_policy_document.lambda_assume.json
  permissions_boundary = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:policy/${local.name}-${var.env}-runtime-boundary"
  tags                 = local.tags
}

resource "aws_iam_role_policy_attachment" "lambda_basic" {
  role       = aws_iam_role.lambda.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy_attachment" "lambda_s3" {
  role       = aws_iam_role.lambda.name
  policy_arn = aws_iam_policy.lambda_s3.arn
}

# ---------------------------------------------------------------------------
# Lambda function
# ---------------------------------------------------------------------------

resource "aws_lambda_function" "api" {
  function_name    = "${local.name}-${var.env}"
  role             = aws_iam_role.lambda.arn
  filename         = var.lambda_zip_path
  source_code_hash = filebase64sha256(var.lambda_zip_path)
  handler          = "bootstrap"
  runtime          = "provided.al2023"
  architectures    = ["arm64"]
  memory_size      = 1769 # one full vCPU: CPU share follows memory, and most requests wait on CPU
  timeout          = 30

  # Production only. Above the highest it has needed.
  reserved_concurrent_executions = var.env == "production" ? 300 : -1

  environment {
    variables = {
      BUCKET_NAME      = aws_s3_bucket.data.id
      DEFECTS_TABLE    = aws_dynamodb_table.defects.name
      ENV              = var.env
      IMAGE_DOMAIN     = var.app_domain
      TEMPLATE_ENGINE  = var.template_engine
      WATCHER_INTERVAL = var.watcher_interval
    }
  }

  tags = local.tags
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${aws_lambda_function.api.function_name}"
  retention_in_days = 14
  tags              = local.tags
}

# Counts lookups by a deprecated id (game_id and older) instead of entry_id. The
# aliases can go once this has been zero for 30 days, longer than the logs are
# kept. The log line's caller says which app.
resource "aws_cloudwatch_log_metric_filter" "alias_lookups" {
  name           = "${aws_lambda_function.api.function_name}-alias-lookups"
  log_group_name = aws_cloudwatch_log_group.api.name
  pattern        = "\"INFO alias lookup\""
  metric_transformation {
    name      = "AliasLookups"
    namespace = "pfsrd2-data-api/${var.env}"
    value     = "1"
  }
}

# ---------------------------------------------------------------------------
# Lambda Function URL — CloudFront uses this as the API origin via OAC
# ---------------------------------------------------------------------------

resource "aws_lambda_function_url" "api" {
  function_name      = aws_lambda_function.api.function_name
  authorization_type = "AWS_IAM"
}

# CloudFront invoke grants live with each distribution in infra-frontend's
# *-cf modules, scoped by source_arn. An unscoped cloudfront.amazonaws.com
# grant here would let any distribution in any account invoke.

# ─── Defect reports ──────────────────────────────────────────────────────────
#
# User-submitted "this applied/rendered wrong" records, wyrd pattern
# (wyrd/defects.py): full reproduction context + required reason, status
# lifecycle new → accepted | dismissed, triaged via the pf2 defects CLI.

resource "aws_dynamodb_table" "defects" {
  name         = "521studios-${var.env}-pfsrd2-defects"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"
  tags         = local.tags

  attribute {
    name = "id"
    type = "S"
  }
  attribute {
    name = "status"
    type = "S"
  }
  attribute {
    name = "created_at"
    type = "S"
  }

  global_secondary_index {
    name            = "status-created_at-index"
    hash_key        = "status"
    range_key       = "created_at"
    projection_type = "ALL"
  }
}

data "aws_iam_policy_document" "defects_write" {
  statement {
    actions   = ["dynamodb:PutItem"]
    resources = [aws_dynamodb_table.defects.arn]
  }
}

resource "aws_iam_role_policy" "lambda_defects_write" {
  name   = "${local.name}-${var.env}-defects-write"
  role   = aws_iam_role.lambda.id
  policy = data.aws_iam_policy_document.defects_write.json
}
