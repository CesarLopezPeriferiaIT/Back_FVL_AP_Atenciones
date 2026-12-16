-- Apply with a migration principal against BD_CONTROL_PRENATAL, the database that LOGIN and AP
-- share in every environment (decision 2026-12-16, D-09). Apply the LOGIN schema first.
-- This file is not executed by the API process.
SET XACT_ABORT ON;
IF DB_NAME() <> N'BD_CONTROL_PRENATAL'
    THROW 51000, 'Apply the AP migration on BD_CONTROL_PRENATAL.', 1;
IF OBJECT_ID('dbo.usuario', 'U') IS NULL
    THROW 51001, 'Apply the LOGIN schema on BD_CONTROL_PRENATAL before the AP migration.', 1;
BEGIN TRANSACTION;

IF OBJECT_ID('dbo.ap_atencion_visita', 'U') IS NULL
CREATE TABLE dbo.ap_atencion_visita (
    visit_id uniqueidentifier NOT NULL,
    episode_id nvarchar(128) NOT NULL,
    site_id nvarchar(64) NOT NULL,
    owner_subject_id nvarchar(128) NOT NULL,
    status varchar(10) NOT NULL,
    server_version bigint NOT NULL,
    updated_at datetime2(3) NOT NULL,
    protected_snapshot nvarchar(max) NOT NULL,
    protected_summary nvarchar(max) NOT NULL,
    CONSTRAINT PK_ap_atencion_visita PRIMARY KEY (visit_id),
    CONSTRAINT CK_ap_atencion_visita_status CHECK (status IN ('active', 'closed')),
    CONSTRAINT CK_ap_atencion_visita_version CHECK (server_version > 0)
);

IF OBJECT_ID('dbo.ap_atencion_operacion', 'U') IS NULL
CREATE TABLE dbo.ap_atencion_operacion (
    installation_id nvarchar(128) NOT NULL,
    subject_id nvarchar(128) NOT NULL,
    site_id nvarchar(64) NOT NULL,
    operation_id uniqueidentifier NOT NULL,
    visit_id uniqueidentifier NOT NULL,
    episode_id nvarchar(128) NOT NULL,
    event_type nvarchar(64) NOT NULL,
    captured_at datetimeoffset(3) NOT NULL,
    base_server_version bigint NULL,
    result_server_version bigint NOT NULL,
    request_digest binary(32) NOT NULL,
    protected_payload nvarchar(max) NOT NULL,
    receipt_id uniqueidentifier NOT NULL,
    acknowledged_at datetime2(3) NOT NULL
        CONSTRAINT DF_ap_atencion_operacion_ack DEFAULT (sysutcdatetime()),
    CONSTRAINT PK_ap_atencion_operacion
    PRIMARY KEY (installation_id, subject_id, operation_id),
    CONSTRAINT UQ_ap_atencion_operacion_receipt UNIQUE (receipt_id),
    CONSTRAINT FK_ap_atencion_operacion_visit
        FOREIGN KEY (visit_id) REFERENCES dbo.ap_atencion_visita (visit_id),
    CONSTRAINT CK_ap_atencion_operacion_versions
        CHECK (base_server_version IS NULL OR base_server_version >= 0)
);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('dbo.ap_atencion_visita') AND name = 'IX_ap_atencion_visita_active_page')
CREATE INDEX IX_ap_atencion_visita_active_page
    ON dbo.ap_atencion_visita (owner_subject_id, site_id, status, updated_at DESC, visit_id ASC);

COMMIT TRANSACTION;
