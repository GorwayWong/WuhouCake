package db.migration;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import org.flywaydb.core.api.migration.BaseJavaMigration;
import org.flywaydb.core.api.migration.Context;

public class V45__package_image_dimensions extends BaseJavaMigration {
    @Override public void migrate(Context context) throws Exception {
        var connection = context.getConnection();
        try (var ddl = connection.createStatement()) {
            ddl.execute("""
                    ALTER TABLE cake_order_package_image ADD COLUMN width integer, ADD COLUMN height integer,
                        ADD COLUMN introduced_version bigint NOT NULL DEFAULT 0
                    """);
            // Fetch one validated JPEG/PNG at a time. Only its header is needed.
            try (var select = connection.prepareStatement("SELECT package_id,item_id,image_id,content FROM cake_order_package_image");
                 var update = connection.prepareStatement("""
                         UPDATE cake_order_package_image SET width=?,height=? WHERE package_id=? AND item_id=? AND image_id=?
                         """)) {
                select.setFetchSize(1);
                try (var rows = select.executeQuery()) {
                    while (rows.next()) {
                        try (var content = rows.getBinaryStream("content");
                             var input = new MemoryCacheImageInputStream(content)) {
                            var readers = ImageIO.getImageReaders(input);
                            if (!readers.hasNext()) throw new IllegalStateException("Unknown package image format: " + rows.getObject(3));
                            var reader = readers.next();
                            try {
                                reader.setInput(input, true, true);
                                update.setInt(1, reader.getWidth(0));
                                update.setInt(2, reader.getHeight(0));
                            } finally { reader.dispose(); }
                        }
                        for (int column = 1; column <= 3; column++) update.setObject(column + 2, rows.getObject(column));
                        update.executeUpdate();
                    }
                }
            }
            ddl.execute("ALTER TABLE cake_order_package_image ALTER COLUMN width SET NOT NULL, ALTER COLUMN height SET NOT NULL");
        }
    }
}
