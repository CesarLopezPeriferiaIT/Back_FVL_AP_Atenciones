/*
NOT FOR DEPLOYMENT — inert schema proposal for D-09 review only.

This file intentionally contains no executable SQL. The DDL below is a design
candidate derived from the local General_creacion_base_datos.sql. Do not remove
this comment or apply this file until FVL approves identity mapping, SQL Server
version/compatibility, constraints, encryption, retention, backup and migration
ownership under D-09.

The existing mat_sync_operacion table does not store the protected operation
body, snapshot, summary or a durable receipt projection. The candidate adds AP
owned persistence without writing to Back_FVL_Login tables. Payload values are
JSON envelopes containing only opaque base64 ciphertext and approved metadata.

Proposed DDL (non-executable):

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

CREATE INDEX IX_ap_atencion_visita_active_page
    ON dbo.ap_atencion_visita (owner_subject_id, site_id, status, updated_at DESC, visit_id ASC);
*/
