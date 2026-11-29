"""Call from the approved-manifest CI notebook with the metadata lakehouse attached."""
import hashlib
import json


def publish(spark, snapshot):
    from delta.tables import DeltaTable
    from pyspark.sql import functions as F
    from pyspark.sql.types import StructType, StructField, StringType, BooleanType

    release = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    fields = {
        "dataset_registration": "dataset_id name description owner steward classification retention source_provider schedule active_schema_version approval ingestion_manifest_json",
        "dataset_target": "dataset_id workspaceId lakehouseId lakehouse schema table",
        "dataset_column": "dataset_id name type description_en description_fr personal_information is_key",
    }
    keys = {"dataset_registration": ["dataset_id"], "dataset_target": ["workspaceId","lakehouseId","schema","table"],
            "dataset_column": ["dataset_id","name"]}
    for table, names in fields.items():
        schema = StructType([StructField(name, BooleanType() if name in {"personal_information","is_key"} else StringType())
                             for name in names.split()])
        rows = spark.createDataFrame(snapshot[table], schema).withColumn("release_id", F.lit(release))
        rows.limit(0).write.format("delta").mode("ignore").saveAsTable(table)
        condition = " AND ".join(f"t.`{key}` = s.`{key}`" for key in ["release_id", *keys[table]])
        DeltaTable.forName(spark, table).alias("t").merge(rows.alias("s"), condition).whenNotMatchedInsertAll().execute()
    pointer = spark.createDataFrame([(release, *(len(snapshot[t]) for t in fields))], ["release_id", *fields])
    pointer.write.format("delta").mode("overwrite").saveAsTable("dataset_register_current")
    return release
